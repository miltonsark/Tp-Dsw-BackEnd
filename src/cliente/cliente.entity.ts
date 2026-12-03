import { BeforeCreate, BeforeUpdate, Entity, Index, ManyToOne, OptionalProps, PrimaryKey, Property, Unique } from '@mikro-orm/core';
import { ObjectId } from 'mongodb';
import { terminosDe } from '../shared/utils/terminos.js';
import { Localidad } from '../localidad/localidad.entity.js';

@Entity({ collection: 'clientes' })
export class Cliente {
    // Se calcula solo (ver calcularTerminos): no hace falta pasarlo al crear
    [OptionalProps]?: 'terminos';

    @PrimaryKey({ type: 'ObjectId' })
    _id!: ObjectId;

    @Property({ type: 'string' })
    nombre!: string;

    @Property({ type: 'string' })
    apellido!: string;

    // Un DNI, un cliente: el índice único evita duplicados aunque dos altas lleguen a la vez
    @Property({ type: 'string' })
    @Unique()
    dni!: string;

    @Property({ type: 'string' })
    mail!: string;

    @Property({ type: 'string' })
    telefono!: string;

    @Property({ type: 'string' })
    direccion!: string;

    @Property({ type: 'string' })
    razon_social!: string;

    // Cliente N --- 1 Localidad (nullable para no romper clientes cargados antes)
    @ManyToOne(() => Localidad, { nullable: true, fieldName: 'localidadId' })
    localidad?: Localidad | null;

    @Property({ type: 'string', nullable: true })
    imagenUrl?: string;

    /** Palabras de nombre, apellido, razón social, DNI y mail, normalizadas e indexadas para buscar rápido (shared/utils/terminos.ts). */
    @Property({ type: 'array', hidden: true })
    @Index()
    terminos: string[] = [];

    @BeforeCreate()
    @BeforeUpdate()
    calcularTerminos() {
        this.terminos = terminosDe(this.nombre, this.apellido, this.razon_social, this.dni, this.mail);
    }
}
