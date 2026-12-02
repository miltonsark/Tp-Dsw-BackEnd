import { Router } from 'express';
import { findAll, findOne, add, update, remove, concretar, cancelar, resumen } from './venta.controller.js';
import { protectRoute, requireRole } from '../middleware/roleAuth.middleware.js';
import { validateBody } from '../middleware/validate.middleware.js';
import { cancelarVentaSchema, concretarVentaSchema, createVentaSchema, updateVentaSchema } from '../validators/venta.validator.js';
import { facturar, findByVenta as facturaDeLaVenta } from '../factura/factura.controller.js';
import { asyncHandler } from '../middleware/async-handler.js';

export const ventaRouter = Router();

const validarAlta = validateBody(createVentaSchema);
const validarCambios = validateBody(updateVentaSchema);

// Vendedores y admin gestionan todas las ventas. El cliente ve solo las suyas y puede
// generar un pedido propio (el servicio fuerza su clienteId y el estado "pendiente").
ventaRouter.get('/', protectRoute, requireRole('admin', 'vendedor', 'cliente'), asyncHandler(findAll));
// Indicadores del panel del personal (antes de /:id para que "resumen" no se tome como un id)
ventaRouter.get('/resumen', protectRoute, requireRole('admin', 'vendedor'), asyncHandler(resumen));
ventaRouter.get('/:id', protectRoute, requireRole('admin', 'vendedor', 'cliente'), asyncHandler(findOne));
ventaRouter.post('/', protectRoute, requireRole('admin', 'vendedor', 'cliente'), validarAlta, asyncHandler(add));
ventaRouter.put('/:id', protectRoute, requireRole('admin', 'vendedor'), validarCambios, asyncHandler(update));
ventaRouter.patch('/:id', protectRoute, requireRole('admin', 'vendedor'), validarCambios, asyncHandler(update));
ventaRouter.delete('/:id', protectRoute, requireRole('admin'), asyncHandler(remove));

// CUU Concretar Venta: el vendedor confirma el pedido (descuenta stock y queda a su nombre).
ventaRouter.post('/:id/concretar', protectRoute, requireRole('admin', 'vendedor'), validateBody(concretarVentaSchema), asyncHandler(concretar));
// Cancelación: vendedor/admin cancelan pendientes o concretadas; el cliente, solo sus pedidos pendientes.
ventaRouter.post('/:id/cancelar', protectRoute, requireRole('admin', 'vendedor', 'cliente'), validateBody(cancelarVentaSchema), asyncHandler(cancelar));

// CUU Realizar facturación: emite la factura de una venta concretada (la venta pasa a facturada).
ventaRouter.post('/:id/facturar', protectRoute, requireRole('admin', 'vendedor'), asyncHandler(facturar));
// La factura de la venta; el cliente solo accede a la de sus propias compras.
ventaRouter.get('/:id/factura', protectRoute, requireRole('admin', 'vendedor', 'cliente'), asyncHandler(facturaDeLaVenta));
