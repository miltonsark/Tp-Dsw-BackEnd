/** Tipos de imagen que acepta la API, reconocidos por el contenido del archivo (no por lo que declara el cliente). */
export interface TipoImagen {
    /** Tipo MIME real, el que se guarda y se usa al servir la imagen. */
    mime: 'image/jpeg' | 'image/png' | 'image/webp';
    /** Extensión que se le pone al archivo guardado. */
    extension: 'jpg' | 'png' | 'webp';
}

const JPEG: TipoImagen = { mime: 'image/jpeg', extension: 'jpg' };
const PNG: TipoImagen = { mime: 'image/png', extension: 'png' };
const WEBP: TipoImagen = { mime: 'image/webp', extension: 'webp' };

const empiezaCon = (buffer: Buffer, bytes: number[], desde = 0) =>
    buffer.length >= desde + bytes.length && bytes.every((byte, i) => buffer[desde + i] === byte);

/**
 * Reconoce JPEG, PNG y WebP por sus primeros bytes ("magic bytes").
 * El tipo MIME y el nombre de archivo los manda el cliente y se pueden falsear
 * (un .html declarado como image/png): el contenido, no.
 * Devuelve null si no es ninguno de esos formatos.
 */
export function detectarImagen(buffer: Buffer): TipoImagen | null {
    if (empiezaCon(buffer, [0xff, 0xd8, 0xff])) return JPEG;
    if (empiezaCon(buffer, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return PNG;
    // WebP: "RIFF" + tamaño de 4 bytes + "WEBP"
    if (empiezaCon(buffer, [0x52, 0x49, 0x46, 0x46]) && empiezaCon(buffer, [0x57, 0x45, 0x42, 0x50], 8)) return WEBP;
    return null;
}
