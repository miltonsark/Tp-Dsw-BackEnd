import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { put } from '@vercel/blob';
import { Request, Response, NextFunction } from 'express';
import { RequestContext } from '@mikro-orm/core';
import { detectarImagen, type TipoImagen } from '../shared/utils/imagen.js';

/**
 * Dónde se guardan las imágenes subidas:
 * - En Vercel (con BLOB_READ_WRITE_TOKEN): en Vercel Blob, porque el disco de una función no se conserva.
 *   La URL guardada es la URL pública completa del archivo.
 * - En desarrollo: en public/uploads, servida por express.static como /uploads/<archivo>.
 *
 * En los dos casos el archivo llega primero a memoria y se escribe recién después de verificar,
 * por sus primeros bytes, que de verdad es una imagen (JPEG, PNG o WebP).
 */
const usarBlob = () => Boolean(process.env.BLOB_READ_WRITE_TOKEN);

const uploadDir = 'public/uploads';

const MENSAJE_FORMATO = 'Solo se permiten imágenes JPEG, PNG o WebP';

/**
 * Nombre único y sin caracteres raros: 1764093600000-tractor-rojo.jpg.
 * La extensión sale del tipo detectado en el contenido, nunca del nombre que manda el cliente.
 */
function nombreArchivo(original: string, tipo: TipoImagen): string {
    const base = path.basename(original, path.extname(original))
        .normalize('NFD').replace(/[̀-ͯ]/g, '')
        .replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '')
        .toLowerCase() || 'imagen';
    return `${Date.now()}-${base}.${tipo.extension}`;
}

// Primer filtro, barato: descarta lo que ni siquiera declara ser una imagen permitida.
// No alcanza como control (el tipo declarado se puede falsear): la verificación real es por contenido.
const fileFilter = (req: Request, file: Express.Multer.File, cb: multer.FileFilterCallback) => {
    const allowedMimes = ['image/jpeg', 'image/png', 'image/webp'];
    if (allowedMimes.includes(file.mimetype)) {
        cb(null, true);
    } else {
        cb(new Error(MENSAJE_FORMATO));
    }
};

const limits = { fileSize: 5 * 1024 * 1024 }; // 5MB máx

const upload = multer({ storage: multer.memoryStorage(), fileFilter, limits });

/** Guarda la imagen ya verificada y devuelve la URL que se graba en el producto o servicio. */
async function guardarImagen(file: Express.Multer.File, tipo: TipoImagen): Promise<string> {
    const nombre = nombreArchivo(file.originalname, tipo);
    if (!usarBlob()) {
        await fs.promises.mkdir(uploadDir, { recursive: true });
        await fs.promises.writeFile(path.join(uploadDir, nombre), file.buffer);
        return `/uploads/${nombre}`;
    }
    const { url } = await put(`imagenes/${nombre}`, file.buffer, {
        access: 'public',
        contentType: tipo.mime,
        addRandomSuffix: true,
    });
    return url;
}

/**
 * Middleware para recibir una imagen opcional en el campo "imagen".
 *
 * Multer procesa el archivo con eventos de stream y en ese proceso se pierde el
 * RequestContext de MikroORM; por eso se guarda el EntityManager de la request
 * antes y se vuelve a crear el contexto después. Además, si el archivo no es
 * válido, responde 400 con un mensaje claro en lugar de un error 500.
 */
function uploadImagen(req: Request, res: Response, next: NextFunction) {
    const em = RequestContext.getEntityManager();

    upload.single('imagen')(req, res, async (error?: unknown) => {
        if (error) {
            const message = error instanceof multer.MulterError && error.code === 'LIMIT_FILE_SIZE'
                ? 'La imagen supera el máximo permitido de 5MB'
                : error instanceof Error ? error.message : 'No se pudo procesar la imagen';
            return res.status(400).json({ message });
        }

        // Los controladores leen la URL de res.locals.imagenUrl (solo si se subió una imagen)
        if (req.file) {
            // El contenido manda: un .html o un .exe declarado como image/png se rechaza acá
            const tipo = detectarImagen(req.file.buffer);
            if (!tipo) return res.status(400).json({ message: MENSAJE_FORMATO });

            try {
                res.locals.imagenUrl = await guardarImagen(req.file, tipo);
            } catch (e) {
                console.error('[imagen] No se pudo guardar la imagen:', (e as Error).message);
                return res.status(502).json({ message: 'No se pudo guardar la imagen. Probá de nuevo en un momento.' });
            }
        }

        if (em) {
            return RequestContext.create(em, next);
        }
        next();
    });
}

export { upload, uploadImagen, nombreArchivo };
