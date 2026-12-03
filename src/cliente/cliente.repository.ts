import { BaseRepository } from '../shared/base.repository.js';
import { Cliente } from './cliente.entity.js';

export class ClienteRepository extends BaseRepository<Cliente> {
    protected readonly entity = Cliente;
    protected readonly orden = { apellido: 'asc', nombre: 'asc' } as const;
    protected readonly populate = ['localidad'];

    /** Cliente con ese DNI (ya normalizado, sin puntos), si existe. */
    async findByDni(dni: string): Promise<Cliente | undefined> {
        return (await this.em.findOne(Cliente, { dni })) ?? undefined;
    }
}
