import { describe, expect, it } from 'vitest';
import { compressImageFile, dataUrlBytes, fitWithin } from './compressImage';

describe('compressImage', () => {
    it('scales the longest side down and never scales up', () => {
        expect(fitWithin(4032, 3024, 1600)).toEqual({ width: 1600, height: 1200 });
        expect(fitWithin(3024, 4032, 1600)).toEqual({ width: 1200, height: 1600 });
        expect(fitWithin(600, 600, 1600)).toEqual({ width: 600, height: 600 });
    });

    it('measures the decoded size of a data URL', () => {
        expect(dataUrlBytes(`data:image/jpeg;base64,${Buffer.alloc(10).toString('base64')}`)).toBe(10);
    });

    it('keeps a small supported image as it is', async () => {
        const file = new File([new Uint8Array([137, 80, 78, 71])], 'qr.png', { type: 'image/png' });
        await expect(compressImageFile(file)).resolves.toBe('data:image/png;base64,iVBORw==');
    });
});
