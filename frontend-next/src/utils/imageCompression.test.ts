import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    compressImageFile,
    dataUrlByteLength,
    ImageTooLargeError,
    RECEIPT_COMPRESSION,
} from './imageCompression';

const dataUrlOfSize = (bytes: number) =>
    `data:image/jpeg;base64,${Buffer.alloc(bytes).toString('base64')}`;

const stubBrowserImaging = (outputSizes: number[]) => {
    class FakeImage {
        width = 4000;
        height = 3000;
        onload: (() => void) | null = null;
        onerror: (() => void) | null = null;
        set src(_value: string) {
            queueMicrotask(() => this.onload?.());
        }
    }
    vi.stubGlobal('Image', FakeImage);
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
        fillRect: vi.fn(),
        drawImage: vi.fn(),
    } as unknown as CanvasRenderingContext2D);
    let call = 0;
    return vi.spyOn(HTMLCanvasElement.prototype, 'toDataURL')
        .mockImplementation(() => dataUrlOfSize(outputSizes[call++]));
};

describe('client-side image compression', () => {
    afterEach(() => {
        vi.restoreAllMocks();
        vi.unstubAllGlobals();
    });

    it('measures the decoded size of a data URL', () => {
        expect(dataUrlByteLength(dataUrlOfSize(10))).toBe(10);
        expect(dataUrlByteLength(dataUrlOfSize(11))).toBe(11);
        expect(dataUrlByteLength(dataUrlOfSize(12))).toBe(12);
    });

    it('accepts a large original when the compressed result fits', async () => {
        stubBrowserImaging([400_000]);
        const original = new Blob([new Uint8Array(8 * 1024 * 1024)], { type: 'image/jpeg' });

        const result = await compressImageFile(original, RECEIPT_COMPRESSION);
        expect(dataUrlByteLength(result)).toBe(400_000);
    });

    it('tries a smaller step when the first result is over the limit', async () => {
        const toDataURL = stubBrowserImaging([3 * 1024 * 1024, 500_000]);

        const result = await compressImageFile(new Blob(['x'], { type: 'image/png' }), RECEIPT_COMPRESSION);
        expect(toDataURL).toHaveBeenCalledTimes(2);
        expect(dataUrlByteLength(result)).toBe(500_000);
    });

    it('rejects only when every step is still over the limit', async () => {
        stubBrowserImaging([3 * 1024 * 1024, 3 * 1024 * 1024, 3 * 1024 * 1024]);

        await expect(compressImageFile(new Blob(['x'], { type: 'image/png' }), RECEIPT_COMPRESSION))
            .rejects.toBeInstanceOf(ImageTooLargeError);
    });
});
