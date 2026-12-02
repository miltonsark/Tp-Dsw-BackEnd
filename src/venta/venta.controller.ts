import { Request, Response } from 'express';
import { VentaService } from './venta.service.js';
import { queryString } from '../shared/utils/query.js';
import { leerPaginacion } from '../shared/utils/paginacion.js';

const service = new VentaService();

/** Listado. Con ?pagina=N devuelve esa página y el total; sin pagina, la lista completa. */
export async function findAll(req: Request, res: Response) {
    const filtros = {
        estado: queryString(req, 'estado'),
        clienteId: queryString(req, 'clienteId'),
        vendedorId: queryString(req, 'vendedorId'),
        desde: queryString(req, 'desde'),
        hasta: queryString(req, 'hasta'),
        busqueda: queryString(req, 'busqueda'),
    };
    const paginacion = leerPaginacion(req);
    res.json(paginacion ? await service.findPage(filtros, paginacion, req.user) : { data: await service.findAll(filtros, req.user) });
}

/** Indicadores del panel: pedidos pendientes y ventas del período (por defecto, el mes actual). */
export async function resumen(req: Request, res: Response) {
    const filtros = { desde: queryString(req, 'desde'), hasta: queryString(req, 'hasta') };
    res.json({ data: await service.resumen(filtros, req.user) });
}

export async function findOne(req: Request, res: Response) {
    res.json({ data: await service.findOne(req.params.id, req.user) });
}

export async function add(req: Request, res: Response) {
    const { venta, notificacion } = await service.create(req.body.sanitizedInput, req.user);
    res.status(201).json({ message: 'Venta creada', data: venta, notificacion });
}

export async function update(req: Request, res: Response) {
    const data = await service.update(req.params.id, req.body.sanitizedInput);
    res.json({ message: 'Venta actualizada exitosamente', data });
}

export async function remove(req: Request, res: Response) {
    await service.remove(req.params.id);
    res.json({ message: 'Venta eliminada exitosamente' });
}

export async function concretar(req: Request, res: Response) {
    const { venta, notificacion } = await service.concretar(req.params.id, req.body.sanitizedInput, req.user);
    res.json({ message: 'Venta concretada', data: venta, notificacion });
}

export async function cancelar(req: Request, res: Response) {
    const { venta, notificacion } = await service.cancelar(req.params.id, req.user, req.body.sanitizedInput);
    res.json({ message: 'Venta cancelada', data: venta, notificacion });
}
