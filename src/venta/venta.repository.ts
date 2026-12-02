import { ObjectId } from 'mongodb';
import { BaseRepository } from '../shared/base.repository.js';
import { ItemVenta } from './item-venta.entity.js';
import { Venta } from './venta.entity.js';
import { Producto } from '../producto/producto.entity.js';
import type { EstadoVenta } from './venta.estados.js';

/** Cuántas unidades de un producto mueve una venta (los renglones del mismo producto ya sumados). */
export interface MovimientoStock {
    producto: Producto;
    cantidad: number;
}

export interface ItemVentaInput {
    producto: ObjectId;
    cantidad: number;
    precioUnitario: number;
}

export class VentaRepository extends BaseRepository<Venta> {
    protected readonly entity = Venta;
    protected readonly orden = { fechaContacto: 'desc' } as const;
    protected readonly populate = ['cliente', 'cliente.localidad', 'vendedor', 'items', 'items.producto', 'servicios'];

    /** Igual que findAll, pero de la más nueva a la más vieja. */
    public override async findAll(filters: Record<string, unknown> = {}): Promise<Venta[]> {
        return this.em.find(Venta, filters, {
            populate: this.populate as any,
            orderBy: { fechaContacto: 'desc' },
        });
    }

    /** Crea la venta junto con sus ítems en un solo flush. */
    public async addConItems(data: any, items: ItemVentaInput[]): Promise<Venta> {
        const venta = this.em.create(Venta, data);
        for (const item of items) {
            venta.items.add(this.em.create(ItemVenta, { ...item, venta }));
        }
        await this.em.flush();
        return venta;
    }

    /** Actualiza la venta y, si se envían ítems, reemplaza los anteriores. */
    public async updateConItems(id: ObjectId, data: any, items?: ItemVentaInput[]): Promise<Venta | undefined> {
        const venta = await this.em.findOne(Venta, { _id: id }, { populate: ['items'] });
        if (!venta) return undefined;

        this.em.assign(venta, data);
        if (items) {
            venta.items.removeAll(); // orphanRemoval borra los ítems viejos
            for (const item of items) {
                venta.items.add(this.em.create(ItemVenta, { ...item, venta }));
            }
        }
        await this.em.flush();
        return venta;
    }

    /** Venta con sus ítems y productos cargados, lista para cambiar de estado y tocar el stock. */
    public async findParaGestionar(id: ObjectId): Promise<Venta | undefined> {
        const venta = await this.em.findOne(Venta, { _id: id }, { populate: ['items', 'items.producto', 'cliente', 'cliente.localidad'] });
        return venta ?? undefined;
    }

    /**
     * Cambia el estado solo si la venta sigue en el estado que se leyó, en una sola operación
     * de la base. Si dos personas lo intentan a la vez, una sola lo logra (devuelve true).
     */
    public async cambiarEstadoSi(venta: Venta, desde: EstadoVenta, hacia: EstadoVenta): Promise<boolean> {
        const cambiadas = await this.em.nativeUpdate(Venta, { _id: venta._id, estado: desde } as any, { estado: hacia });
        if (cambiadas > 0) venta.estado = hacia;
        return cambiadas > 0;
    }

    /**
     * Descuenta el stock de cada producto con una actualización condicionada: la base lo resta
     * solo si todavía alcanza (stock >= cantidad), así dos ventas simultáneas no venden de más.
     * Si alguno no alcanza, devuelve lo que ya había descontado y responde cuáles faltaron.
     * Al terminar recarga los productos para que en memoria quede el stock real.
     */
    public async descontarStock(movimientos: MovimientoStock[]): Promise<MovimientoStock[]> {
        const descontados: MovimientoStock[] = [];
        const faltantes: MovimientoStock[] = [];
        for (const movimiento of movimientos) {
            const { producto, cantidad } = movimiento;
            const alcanzo = await this.em.nativeUpdate(Producto, { _id: producto._id, stock: { $gte: cantidad } } as any, { stock: { $inc: -cantidad } } as any);
            (alcanzo > 0 ? descontados : faltantes).push(movimiento);
        }
        if (faltantes.length > 0) await this.sumarStock(descontados);
        await this.recargar(movimientos);
        return faltantes;
    }

    /** Devuelve el stock (al cancelar una venta concretada), con un incremento atómico. */
    public async devolverStock(movimientos: MovimientoStock[]): Promise<void> {
        await this.sumarStock(movimientos);
        await this.recargar(movimientos);
    }

    private async sumarStock(movimientos: MovimientoStock[]): Promise<void> {
        for (const { producto, cantidad } of movimientos) {
            await this.em.nativeUpdate(Producto, { _id: producto._id } as any, { stock: { $inc: cantidad } } as any);
        }
    }

    /** El stock se cambió directo en la base: se vuelve a leer para no guardar después un valor viejo. */
    private async recargar(movimientos: MovimientoStock[]): Promise<void> {
        for (const { producto } of movimientos) {
            await this.em.refresh(producto);
        }
    }

    /**
     * Guarda los demás datos de la venta (vendedor, fechas). El estado y el stock ya se
     * cambiaron antes con operaciones atómicas (cambiarEstadoSi, descontarStock, devolverStock).
     */
    public async guardarCambios(venta: Venta, data: Record<string, unknown>): Promise<void> {
        this.em.assign(venta, data);
        await this.em.flush();
    }

    public async delete(item: { _id: ObjectId }): Promise<Venta | undefined> {
        const venta = await this.em.findOne(Venta, { _id: item._id }, { populate: ['items'] });
        if (!venta) return undefined;

        await this.em.remove(venta).flush(); // cascade borra también los ítems
        return venta;
    }

    /** Ids de las ventas que tienen alguno de estos productos (para buscar ventas por producto). */
    public async ventasConProductos(productoIds: ObjectId[]): Promise<ObjectId[]> {
        if (!productoIds.length) return [];
        const items = await this.em.fork().find(ItemVenta, { producto: { $in: productoIds } }, { fields: ['venta'] as any });
        return items.map((item) => item.venta._id);
    }

    /**
     * Cantidad e importe total de las ventas que cumplen el filtro, calculados en la base
     * (una agregación que suma cantidad × precio de los ítems), sin traer las ventas.
     * El filtro usa los nombres de campo de la base (vendedorId, fechaDeVenta).
     */
    public async totales(filtro: Record<string, unknown>): Promise<{ cantidad: number; importe: number }> {
        const [resultado] = await (this.em as any).aggregate(Venta, [
            { $match: filtro },
            { $lookup: { from: 'items_venta', localField: '_id', foreignField: 'ventaId', as: 'items' } },
            { $project: { importe: { $sum: { $map: { input: '$items', in: { $multiply: ['$$this.cantidad', '$$this.precioUnitario'] } } } } } },
            { $group: { _id: null, cantidad: { $sum: 1 }, importe: { $sum: '$importe' } } },
        ]);
        return { cantidad: resultado?.cantidad ?? 0, importe: resultado?.importe ?? 0 };
    }

    public async hasProducto(productoId: ObjectId): Promise<boolean> {
        return (await this.em.count(ItemVenta, { producto: productoId })) > 0;
    }

    public async hasServicio(servicioId: ObjectId): Promise<boolean> {
        return (await this.em.count(Venta, { servicios: servicioId })) > 0;
    }

    public async hasCliente(clienteId: ObjectId): Promise<boolean> {
        return (await this.em.count(Venta, { cliente: clienteId })) > 0;
    }

    public async hasVendedor(vendedorId: ObjectId): Promise<boolean> {
        return (await this.em.count(Venta, { vendedor: vendedorId })) > 0;
    }
}
