export class ImageTooLargeError extends Error {
    constructor() {
        super('Image is too large');
        this.name = 'ImageTooLargeError';
    }
}

export interface CompressionStep {
    maxDimension: number;
    quality: number;
}

export interface CompressionOptions {
    /** Upper limit for the decoded size of the compressed image, in bytes. */
    maxBytes: number;
    /** Tried in order until the output fits in `maxBytes`. */
    steps: CompressionStep[];
}

const MB = 1024 * 1024;

// The API accepts images up to 3 MB and request bodies up to 5 MB.
export const RECEIPT_COMPRESSION: CompressionOptions = {
    maxBytes: 2.5 * MB,
    steps: [
        { maxDimension: 1600, quality: 0.75 },
        { maxDimension: 1200, quality: 0.7 },
        { maxDimension: 900, quality: 0.6 },
    ],
};

export const PROFILE_PHOTO_COMPRESSION: CompressionOptions = {
    maxBytes: 1 * MB,
    steps: [
        { maxDimension: 800, quality: 0.82 },
        { maxDimension: 640, quality: 0.72 },
        { maxDimension: 480, quality: 0.65 },
    ],
};

// QR codes need crisp edges, so this keeps more resolution and quality.
export const QR_COMPRESSION: CompressionOptions = {
    maxBytes: 1.8 * MB,
    steps: [
        { maxDimension: 1400, quality: 0.92 },
        { maxDimension: 1100, quality: 0.88 },
        { maxDimension: 900, quality: 0.85 },
    ],
};

export const dataUrlByteLength = (dataUrl: string): number => {
    const payload = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0;
    return Math.floor((payload.length * 3) / 4) - padding;
};

const loadImage = (file: Blob): Promise<HTMLImageElement> =>
    new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => {
            const img = new Image();
            img.onload = () => resolve(img);
            img.onerror = () => reject(new Error('Failed to load image'));
            img.src = reader.result as string;
        };
        reader.onerror = () => reject(new Error('Failed to read file'));
        reader.readAsDataURL(file);
    });

/**
 * Re-encodes an image file as a JPEG data URL. The size limit applies to the
 * compressed result, so large camera photos are accepted as long as they shrink.
 */
export const compressImageFile = async (file: Blob, options: CompressionOptions): Promise<string> => {
    const img = await loadImage(file);

    for (const step of options.steps) {
        const ratio = Math.min(1, step.maxDimension / Math.max(img.width, img.height));
        const width = Math.max(1, Math.round(img.width * ratio));
        const height = Math.max(1, Math.round(img.height * ratio));

        const canvas = document.createElement('canvas');
        canvas.width = width;
        canvas.height = height;
        const ctx = canvas.getContext('2d');
        if (!ctx) throw new Error('Image processing is not supported');
        // JPEG has no alpha channel; transparent areas must become white, not black.
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, width, height);
        ctx.drawImage(img, 0, 0, width, height);

        const dataUrl = canvas.toDataURL('image/jpeg', step.quality);
        if (dataUrlByteLength(dataUrl) <= options.maxBytes) return dataUrl;
    }

    throw new ImageTooLargeError();
};
