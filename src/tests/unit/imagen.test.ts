import { describe, it, expect } from 'vitest';
import { detectarImagen } from '../../shared/utils/imagen.js';

describe('detectarImagen (magic bytes)', () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0]);
    const jpeg = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0x10, 0x4a, 0x46]);
    const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WEBPVP8 ')]);

    it('reconoce PNG, JPEG y WebP por su contenido', () => {
        expect(detectarImagen(png)).toEqual({ mime: 'image/png', extension: 'png' });
        expect(detectarImagen(jpeg)).toEqual({ mime: 'image/jpeg', extension: 'jpg' });
        expect(detectarImagen(webp)).toEqual({ mime: 'image/webp', extension: 'webp' });
    });

    it('rechaza un HTML, aunque se declare como imagen', () => {
        expect(detectarImagen(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    });

    it('rechaza GIF (ya no se acepta)', () => {
        expect(detectarImagen(Buffer.from('GIF89a......'))).toBeNull();
    });

    it('rechaza un RIFF que no es WebP (por ejemplo un WAV)', () => {
        const wav = Buffer.concat([Buffer.from('RIFF'), Buffer.from([0x24, 0, 0, 0]), Buffer.from('WAVEfmt ')]);
        expect(detectarImagen(wav)).toBeNull();
    });

    it('rechaza archivos vacíos o demasiado cortos', () => {
        expect(detectarImagen(Buffer.alloc(0))).toBeNull();
        expect(detectarImagen(Buffer.from([0x89, 0x50]))).toBeNull();
    });
});
