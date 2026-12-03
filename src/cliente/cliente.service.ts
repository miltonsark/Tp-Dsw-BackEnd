import type { ObjectId } from 'mongodb';
import { ClienteRepository } from './cliente.repository.js';
import { LocalidadRepository } from '../localidad/localidad.repository.js';
import { VentaRepository } from '../venta/venta.repository.js';
import { SolicitudServicioRepository } from '../solicitud-servicio/solicitud-servicio.repository.js';
import { UsuarioRepository } from '../usuario/usuario.repository.js';
import { BadRequestError, ConflictError, NotFoundError } from '../shared/errors.js';
import { parseId, toObjectId } from '../shared/utils/object-id.js';
import { armarPagina, condicionDeBusqueda, conBusqueda, enTerminosPropios, type Paginacion, regexBusqueda } from '../shared/utils/paginacion.js';

export interface ClienteFiltros {
    nombre?: string;
    apellido?: string;
    dni?: string;
    localidadId?: string;
    /** Texto libre: busca en nombre, apellido, razón social, DNI y mail. */
    busqueda?: string;
}

export class ClienteService {
    constructor(
        private readonly repository = new ClienteRepository(),
        private readonly localidadRepository = new LocalidadRepository(),
        private readonly ventaRepository = new VentaRepository(),
        private readonly solicitudRepository = new SolicitudServicioRepository(),
        private readonly usuarioRepository = new UsuarioRepository(),
    ) {}

    private async consulta(filtros: ClienteFiltros) {
        const query: Record<string, unknown> = {};
        if (filtros.nombre) query.nombre = regexBusqueda(filtros.nombre);
        if (filtros.apellido) query.apellido = regexBusqueda(filtros.apellido);
        if (filtros.dni) query.dni = filtros.dni;
        if (filtros.localidadId) query.localidad = parseId(filtros.localidadId, 'localidadId');
        // Busca en nombre, apellido, razón social, DNI y mail (campo terminos, con índice)
        return conBusqueda(query, await condicionDeBusqueda(filtros.busqueda, enTerminosPropios));
    }

    async findAll(filtros: ClienteFiltros = {}) {
        return this.repository.findAll(await this.consulta(filtros));
    }

    async findPage(filtros: ClienteFiltros, paginacion: Paginacion) {
        const { items, total } = await this.repository.findPage(await this.consulta(filtros), paginacion);
        return armarPagina(items, total, paginacion);
    }

    async findOne(id: string) {
        const cliente = await this.repository.findOne({ _id: parseId(id) });
        if (!cliente) throw new NotFoundError('cliente no encontrado');
        return cliente;
    }

    async create(input: Record<string, unknown>) {
        // input ya validado por createClienteSchema (validate.middleware)
        await this.verificarDniLibre(input.dni);
        const data = await this.resolverLocalidad({ ...input, razon_social: input.razon_social || '' });
        return this.repository.add(data);
    }

    async update(id: string, input: Record<string, unknown>) {
        const clienteId = parseId(id);
        await this.verificarDniLibre(input.dni, clienteId);
        const cliente = await this.repository.update(clienteId, await this.resolverLocalidad(input));
        if (!cliente) throw new NotFoundError('cliente no encontrado');
        return cliente;
    }

    async remove(id: string) {
        const clienteId = parseId(id);
        if (await this.ventaRepository.hasCliente(clienteId)) {
            throw new ConflictError('No se puede eliminar el cliente porque tiene ventas asociadas');
        }
        if (await this.solicitudRepository.hasCliente(clienteId)) {
            throw new ConflictError('No se puede eliminar el cliente porque tiene solicitudes de servicio asociadas');
        }
        const cliente = await this.repository.delete({ _id: clienteId });
        if (!cliente) throw new NotFoundError('cliente no encontrado');
        // Sin ficha, su usuario ya no puede entrar
        await this.usuarioRepository.desactivarYDesvincular('cliente', clienteId);
    }

    /**
     * Un DNI pertenece a un solo cliente. `propioId` es el cliente que se está editando:
     * puede conservar su DNI. (El índice único de la base cubre las altas simultáneas.)
     */
    private async verificarDniLibre(dni: unknown, propioId?: ObjectId) {
        if (typeof dni !== 'string') return;
        const existente = await this.repository.findByDni(dni);
        if (existente && !(propioId && existente._id.equals(propioId))) {
            throw new ConflictError('Ya existe un cliente con ese DNI');
        }
    }

    /** Convierte localidadId en la referencia a Localidad (null la quita). */
    private async resolverLocalidad(input: Record<string, unknown>) {
        const { localidadId, ...data } = input;
        if (localidadId === undefined) return data;
        if (localidadId === null || localidadId === '') return { ...data, localidad: null };

        const id = toObjectId(localidadId);
        if (!id) throw new BadRequestError('localidadId inválido');
        if (!(await this.localidadRepository.findOne({ _id: id }))) {
            throw new BadRequestError('La localidad indicada no existe');
        }
        return { ...data, localidad: id };
    }
}
