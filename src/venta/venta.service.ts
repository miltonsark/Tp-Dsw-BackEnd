import { ObjectId } from 'mongodb';
import { VentaRepository, ItemVentaInput } from './venta.repository.js';
import { ClienteRepository } from '../cliente/cliente.repository.js';
import { VendedorRepository } from '../Vendedor/vendedor.repository.js';
import { ProductoRepository } from '../producto/producto.repository.js';
import { ServicioRepository } from '../servicio/servicio.repository.js';
import { BadRequestError, ConflictError, ForbiddenError, NotFoundError } from '../shared/errors.js';
import type { MovimientoStock } from './venta.repository.js';
import { descontoStock, motivoRechazo, puedePasar, type EstadoVenta } from './venta.estados.js';
import type { Venta } from './venta.entity.js';
import type { AuthUser } from '../middleware/roleAuth.middleware.js';
import { parseId, toObjectId } from '../shared/utils/object-id.js';
import { UN_DIA_MS, inicioDelDia, inicioDelMes, leerFecha } from '../shared/utils/fechas.js';
import { NOTIFICACION_OMITIDA, VentaNotificador, type Notificacion } from './venta.notificador.js';
import { armarPagina, condicionDeBusqueda, conBusqueda, type Paginacion } from '../shared/utils/paginacion.js';

export interface VentaFiltros {
    estado?: string;
    clienteId?: string;
    vendedorId?: string;
    /** Rango de fecha del pedido (fechaContacto), en formato AAAA-MM-DD; ambos extremos incluidos. */
    desde?: string;
    hasta?: string;
    /** Texto libre: busca en el cliente, el vendedor y los productos de la venta. */
    busqueda?: string;
}

/** Quién hace la petición (null en usos internos/tests: sin restricciones). */
export type Actor = Pick<AuthUser, 'rol' | 'clienteId'> & Partial<Pick<AuthUser, 'vendedorId'>> | null | undefined;

export interface ConcretarInput {
    /** Solo para admin: el vendedor que concreta. Un vendedor concreta siempre a su nombre. */
    vendedorId?: string | null;
    fechaEntrega?: Date | null;
    /** Si es false no se le manda el mail de confirmación al cliente (por defecto se manda). */
    notificarCliente?: boolean;
}

export interface CancelarInput {
    /** Si es false no se le avisa al cliente por mail (por defecto se avisa). */
    notificarCliente?: boolean;
}

/** Resultado de una operación que puede avisarle al cliente por mail. */
export interface ResultadoConAviso {
    venta: Venta;
    /** null cuando la operación no manda mail (ej. una venta cargada por el vendedor). */
    notificacion: Notificacion | null;
}

// El estado y sus fechas no se editan a mano: cambian con concretar / cancelar / facturar
const CAMPOS_SIMPLES = ['fechaContacto', 'fechaEntrega'];

// Lo que define el pedido: solo se puede cambiar mientras la venta está pendiente
const CAMPOS_DEL_PEDIDO = ['clienteId', 'items', 'productoIds', 'servicioIds'];


export class VentaService {
    constructor(
        private readonly repository = new VentaRepository(),
        private readonly clienteRepository = new ClienteRepository(),
        private readonly vendedorRepository = new VendedorRepository(),
        private readonly productoRepository = new ProductoRepository(),
        private readonly servicioRepository = new ServicioRepository(),
        private readonly notificador = new VentaNotificador(),
    ) {}

    private async consulta(filtros: VentaFiltros, actor?: Actor) {
        const query: Record<string, unknown> = {};
        if (filtros.estado) query.estado = filtros.estado;
        if (filtros.clienteId) query.cliente = parseId(filtros.clienteId, 'clienteId');
        if (filtros.vendedorId) query.vendedor = parseId(filtros.vendedorId, 'vendedorId');
        if (filtros.desde || filtros.hasta) {
            const rango: Record<string, Date> = {};
            if (filtros.desde) rango.$gte = this.fecha(filtros.desde, 'desde');
            // "hasta" incluye todo ese día: se toma el inicio del día siguiente como límite exclusivo
            if (filtros.hasta) rango.$lt = new Date(this.fecha(filtros.hasta, 'hasta').getTime() + UN_DIA_MS);
            if (rango.$gte && rango.$lt && rango.$gte >= rango.$lt) {
                throw new BadRequestError('La fecha "desde" no puede ser posterior a "hasta"');
            }
            query.fechaContacto = rango;
        }

        // Un cliente solo ve sus propias compras, filtre lo que filtre
        if (actor?.rol === 'cliente') query.cliente = this.clienteDelActor(actor);

        // Cada palabra puede estar en el cliente, el vendedor o en alguno de los productos
        const condicion = await condicionDeBusqueda(filtros.busqueda, async (enTerminos) => {
            const [clientes, vendedores, productos] = await Promise.all([
                this.clienteRepository.idsDonde(enTerminos),
                this.vendedorRepository.idsDonde(enTerminos),
                this.productoRepository.idsDonde(enTerminos),
            ]);
            const ventas = await this.repository.ventasConProductos(productos);
            const alternativas: Record<string, unknown>[] = [];
            if (clientes.length) alternativas.push({ cliente: { $in: clientes } });
            if (vendedores.length) alternativas.push({ vendedor: { $in: vendedores } });
            if (ventas.length) alternativas.push({ _id: { $in: ventas } });
            return alternativas;
        });
        return conBusqueda(query, condicion);
    }

    /**
     * Indicadores del panel del personal, calculados en la base en vez de traer todas las ventas:
     * - pendientes: pedidos que esperan ser concretados (todos);
     * - ventas y vendido: concretadas o facturadas con fecha de venta en el período
     *   (por defecto, desde el 1 del mes hasta hoy). Un vendedor ve solo las suyas.
     */
    async resumen(filtros: { desde?: string; hasta?: string } = {}, actor?: Actor) {
        const hoy = new Date();
        const desde = filtros.desde ? this.fecha(filtros.desde, 'desde') : inicioDelMes(hoy);
        // "hasta" incluye todo ese día: el límite es el inicio del día siguiente
        const hasta = new Date((filtros.hasta ? this.fecha(filtros.hasta, 'hasta') : inicioDelDia(hoy)).getTime() + UN_DIA_MS);
        if (desde >= hasta) throw new BadRequestError('La fecha "desde" no puede ser posterior a "hasta"');

        const delPeriodo: Record<string, unknown> = {
            estado: { $in: ['concretada', 'facturada'] },
            fechaDeVenta: { $gte: desde, $lt: hasta },
        };
        if (actor?.rol === 'vendedor') {
            const vendedorId = toObjectId(actor.vendedorId);
            if (!vendedorId) throw new ForbiddenError('Tu usuario no tiene una ficha de vendedor asociada');
            delPeriodo.vendedorId = vendedorId;
        }

        const [pendientes, { cantidad, importe }] = await Promise.all([
            this.repository.count({ estado: 'pendiente' }),
            this.repository.totales(delPeriodo),
        ]);
        return {
            pendientes,
            ventas: cantidad,
            vendido: importe,
            desde: desde.toISOString(),
            hasta: new Date(hasta.getTime() - 1).toISOString(),
        };
    }

    async findAll(filtros: VentaFiltros = {}, actor?: Actor) {
        return this.repository.findAll(await this.consulta(filtros, actor));
    }

    async findPage(filtros: VentaFiltros, paginacion: Paginacion, actor?: Actor) {
        const { items, total } = await this.repository.findPage(await this.consulta(filtros, actor), paginacion);
        return armarPagina(items, total, paginacion);
    }

    async findOne(id: string, actor?: Actor) {
        const venta = await this.repository.findOne({ _id: parseId(id) });
        // A un cliente, una venta ajena se le informa como inexistente (no revela que existe)
        if (!venta || (actor?.rol === 'cliente' && !venta.cliente._id.equals(this.clienteDelActor(actor)))) {
            throw new NotFoundError('Venta no encontrada');
        }
        return venta;
    }

    async create(input: Record<string, any>, actor?: Actor): Promise<ResultadoConAviso> {
        if (actor?.rol === 'cliente') {
            // Pedido hecho por el cliente: siempre a su nombre, pendiente y sin vendedor asignado
            const { vendedorId, ...pedido } = input;
            input = { ...pedido, clienteId: this.clienteDelActor(actor).toHexString() };
        }
        if (!input.clienteId) throw new BadRequestError('clienteId es obligatorio');

        const { data, items } = await this.resolverRelaciones(input);
        // Toda venta nace pendiente; se concreta después con POST /ventas/:id/concretar
        data.estado = 'pendiente';
        data.fechaContacto ??= new Date();

        const creada = await this.repository.addConItems(data, items ?? []);
        const venta = await this.findOne(creada._id.toHexString());
        // Al cliente que pidió desde el catálogo se le confirma que el pedido llegó.
        // Una venta cargada por el vendedor se le avisa recién al concretarla.
        const notificacion = actor?.rol === 'cliente' ? await this.notificador.pedidoRecibido(venta) : null;
        return { venta, notificacion };
    }

    async update(id: string, input: Record<string, any>) {
        const ventaId = parseId(id);
        if (CAMPOS_DEL_PEDIDO.some((campo) => campo in input)) {
            const actual = await this.repository.findOne({ _id: ventaId });
            if (actual && actual.estado !== undefined && actual.estado !== 'pendiente') {
                throw new ConflictError(`La venta está ${actual.estado}: ya no se pueden cambiar el cliente, los productos ni los servicios`);
            }
        }
        const { data, items } = await this.resolverRelaciones(input);

        const actualizada = await this.repository.updateConItems(ventaId, data, items);
        if (!actualizada) throw new NotFoundError('Venta no encontrada');
        return this.findOne(id);
    }

    async remove(id: string) {
        const ventaId = parseId(id);
        const actual = await this.repository.findOne({ _id: ventaId });
        if (!actual) throw new NotFoundError('Venta no encontrada');
        if (descontoStock(actual.estado)) {
            throw new ConflictError(`No se puede eliminar una venta ${actual.estado}. Si hace falta anularla, cancelala.`);
        }
        await this.repository.delete({ _id: ventaId });
    }

    /**
     * CUU Concretar Venta: un vendedor confirma un pedido pendiente.
     * Verifica que haya stock de todos los productos, lo descuenta, asigna el vendedor
     * y registra la fecha de venta. Si falta stock de algo, no cambia nada.
     *
     * El estado y el stock se cambian con operaciones atómicas de la base: si dos vendedores
     * concretan a la vez (el mismo pedido, o dos pedidos con el último producto), uno lo logra
     * y el otro recibe 409; nunca se vende más de lo que hay.
     */
    async concretar(id: string, input: ConcretarInput = {}, actor?: Actor): Promise<ResultadoConAviso> {
        const venta = await this.ventaParaGestionar(id);
        this.exigirTransicion(venta, 'concretada');

        const vendedorId = await this.vendedorQueConcreta(venta, input, actor);
        const hoy = new Date();
        if (input.fechaEntrega && inicioDelDia(input.fechaEntrega) < inicioDelDia(hoy)) {
            throw new BadRequestError('La fecha de entrega no puede ser anterior a hoy');
        }

        const pedidos = movimientosDe(venta);
        // Primer control con lo leído, para avisar sin tocar nada (el control que vale es el atómico)
        exigirStock(pedidos.filter(({ producto, cantidad }) => producto.stock < cantidad));

        // 1. Reclamar la venta: pasa a concretada solo si sigue pendiente
        if (!(await this.repository.cambiarEstadoSi(venta, 'pendiente', 'concretada'))) {
            throw new ConflictError('La venta cambió de estado recién (otra persona la concretó o la canceló). Actualizá la pantalla.');
        }

        // 2. Descontar el stock solo si alcanza; si no, la venta vuelve a pendiente
        const faltantes = await this.repository.descontarStock(pedidos);
        if (faltantes.length > 0) {
            await this.repository.cambiarEstadoSi(venta, 'concretada', 'pendiente');
            exigirStock(faltantes);
        }

        // 3. El resto de los datos de la venta. Si esto falla, se deshace lo anterior
        try {
            await this.repository.guardarCambios(venta, {
                vendedor: vendedorId,
                fechaDeVenta: hoy,
                ...(input.fechaEntrega !== undefined && { fechaEntrega: input.fechaEntrega }),
            });
        } catch (error) {
            await this.repository.devolverStock(pedidos);
            await this.repository.cambiarEstadoSi(venta, 'concretada', 'pendiente');
            throw error;
        }

        // El mail sale después de guardar: si falla, la venta queda concretada igual
        const concretada = await this.findOne(id);
        const notificacion = input.notificarCliente === false
            ? NOTIFICACION_OMITIDA
            : await this.notificador.ventaConcretada(concretada);
        return { venta: concretada, notificacion };
    }

    /**
     * Cancelación de la venta. Vendedor/admin pueden cancelar una venta pendiente o concretada
     * (si estaba concretada, el stock vuelve); el cliente solo puede cancelar sus pedidos pendientes.
     * El cambio de estado es atómico: si dos personas cancelan a la vez, el stock vuelve una sola vez.
     */
    async cancelar(id: string, actor?: Actor, input: CancelarInput = {}): Promise<ResultadoConAviso> {
        const venta = await this.ventaParaGestionar(id);

        if (actor?.rol === 'cliente') {
            if (!venta.cliente._id.equals(this.clienteDelActor(actor))) throw new NotFoundError('Venta no encontrada');
            if (venta.estado !== 'pendiente') {
                throw new ConflictError('Solo podés cancelar pedidos pendientes. Para anular una compra concretada comunicate con tu vendedor.');
            }
        }
        this.exigirTransicion(venta, 'cancelada');

        const estadoLeido = venta.estado as EstadoVenta;
        if (!(await this.repository.cambiarEstadoSi(venta, estadoLeido, 'cancelada'))) {
            throw new ConflictError('La venta cambió de estado recién (otra persona la canceló o la modificó). Actualizá la pantalla.');
        }
        // Solo quien ganó el cambio de estado devuelve el stock
        if (descontoStock(estadoLeido)) {
            await this.repository.devolverStock(movimientosDe(venta));
        }

        await this.repository.guardarCambios(venta, { fechaCancelacion: new Date() });
        const cancelada = await this.findOne(id, actor);
        const notificacion = input.notificarCliente === false
            ? NOTIFICACION_OMITIDA
            : await this.notificador.ventaCancelada(cancelada);
        return { venta: cancelada, notificacion };
    }

    private async ventaParaGestionar(id: string) {
        const venta = await this.repository.findParaGestionar(parseId(id));
        if (!venta) throw new NotFoundError('Venta no encontrada');
        return venta;
    }

    private exigirTransicion(venta: Venta, hacia: EstadoVenta) {
        if (!puedePasar(venta.estado, hacia)) throw new ConflictError(motivoRechazo(venta.estado, hacia));
    }

    /** Un vendedor concreta a su nombre; el admin indica el vendedor (o se usa el ya asignado). */
    private async vendedorQueConcreta(venta: Venta, input: ConcretarInput, actor: Actor) {
        let id: ObjectId | undefined;
        if (actor?.rol === 'vendedor') {
            id = toObjectId(actor.vendedorId) ?? undefined;
            if (!id) throw new ForbiddenError('Tu usuario no tiene una ficha de vendedor asociada');
        } else if (input.vendedorId) {
            id = parseId(input.vendedorId, 'vendedorId');
        } else {
            id = venta.vendedor?._id;
        }
        if (!id) throw new BadRequestError('Indicá qué vendedor concreta la venta (vendedorId)');
        if (!(await this.vendedorRepository.findOne({ _id: id }))) throw new BadRequestError('El vendedor indicado no existe');
        return id;
    }

    /** Fecha AAAA-MM-DD (día en Argentina) o ISO completa → Date; 400 si no es válida. */
    private fecha(valor: string, campo: string): Date {
        const fecha = leerFecha(valor);
        if (Number.isNaN(fecha.getTime())) throw new BadRequestError(`${campo} no es una fecha válida (usá AAAA-MM-DD)`);
        return fecha;
    }

    /** clienteId del usuario cliente logueado (403 si su usuario no tiene ficha de cliente). */
    private clienteDelActor(actor: NonNullable<Actor>) {
        const id = toObjectId(actor.clienteId);
        if (!id) throw new ForbiddenError('Tu usuario no tiene una ficha de cliente asociada');
        return id;
    }

    /** Traduce los ids recibidos en referencias válidas; lanza 400 si algo no existe. */
    private async resolverRelaciones(input: Record<string, any>) {
        const data: Record<string, any> = {};
        let items: ItemVentaInput[] | undefined;

        for (const campo of CAMPOS_SIMPLES) {
            if (campo in input) data[campo] = input[campo];
        }

        if ('clienteId' in input) {
            const id = parseId(input.clienteId, 'clienteId');
            if (!(await this.clienteRepository.findOne({ _id: id }))) throw new BadRequestError('El cliente indicado no existe');
            data.cliente = id;
        }

        if ('vendedorId' in input) {
            if (input.vendedorId === null || input.vendedorId === '') {
                data.vendedor = null;
            } else {
                const id = parseId(input.vendedorId, 'vendedorId');
                if (!(await this.vendedorRepository.findOne({ _id: id }))) throw new BadRequestError('El vendedor indicado no existe');
                data.vendedor = id;
            }
        }

        // items: [{ productoId, cantidad }]. También se acepta productoIds (formato anterior, cantidad 1)
        const itemsInput: { productoId: unknown; cantidad?: unknown }[] | undefined =
            input.items ?? (Array.isArray(input.productoIds)
                ? input.productoIds.map((productoId: unknown) => ({ productoId, cantidad: 1 }))
                : undefined);

        if (itemsInput !== undefined) {
            if (!Array.isArray(itemsInput)) throw new BadRequestError('items debe ser una lista');
            items = [];
            for (const item of itemsInput) {
                const productoId = toObjectId(item?.productoId);
                const cantidad = Number(item?.cantidad);
                if (!productoId) throw new BadRequestError('productoId inválido en items');
                if (!Number.isInteger(cantidad) || cantidad < 1) {
                    throw new BadRequestError('La cantidad de cada ítem debe ser un entero mayor a 0');
                }

                const producto = await this.productoRepository.findOne({ _id: productoId });
                if (!producto) throw new BadRequestError(`El producto ${productoId.toHexString()} no existe`);

                items.push({ producto: productoId, cantidad, precioUnitario: producto.importe_venta });
            }
        }

        if ('servicioIds' in input) {
            if (!Array.isArray(input.servicioIds)) throw new BadRequestError('servicioIds debe ser una lista');
            const ids: ObjectId[] = [];
            for (const raw of input.servicioIds) {
                const id = parseId(raw, 'servicioId');
                if (!(await this.servicioRepository.findOne({ _id: id }))) {
                    throw new BadRequestError(`El servicio ${id.toHexString()} no existe`);
                }
                ids.push(id);
            }
            data.servicios = ids;
        }

        return { data, items };
    }
}

/** Unidades por producto de una venta (un producto puede repetirse en varios renglones). */
function movimientosDe(venta: Venta): MovimientoStock[] {
    const porProducto = new Map<string, MovimientoStock>();
    for (const item of venta.items) {
        const clave = item.producto._id.toHexString();
        const movimiento = porProducto.get(clave) ?? { producto: item.producto, cantidad: 0 };
        movimiento.cantidad += item.cantidad;
        porProducto.set(clave, movimiento);
    }
    return [...porProducto.values()];
}

/** 409 con el detalle de lo que falta (vacío = hay stock de todo). */
function exigirStock(faltantes: MovimientoStock[]): void {
    if (faltantes.length === 0) return;
    const detalle = faltantes.map(({ producto, cantidad }) => `${producto.nombre} (pedido ${cantidad}, disponible ${producto.stock})`);
    throw new ConflictError(`Stock insuficiente: ${detalle.join('; ')}`);
}
