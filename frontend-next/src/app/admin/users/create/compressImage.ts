// Phone photos are routinely 4-8 MB, while the API accepts images up to 3 MB.
export const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
const TARGET_BYTES = 1.5 * 1024 * 1024;
const KEEP_AS_IS_BYTES = 1024 * 1024;
const KEEP_AS_IS_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

// Tried in order. Even the last step leaves enough pixels for a QR code to scan.
const STEPS = [
    { maxDimension: 1600, quality: 0.9 },
    { maxDimension: 1280, quality: 0.85 },
    { maxDimension: 1024, quality: 0.8 },
];

export const fitWithin = (width: number, height: number, maxDimension: number) => {
    const scale = Math.min(1, maxDimension / Math.max(width, height));
    return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
};

export const dataUrlBytes = (dataUrl: string) => {
    const encoded = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
    return Math.floor((encoded.length * 3) / 4) - padding;
};

const readAsDataUrl = (file: File) => new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error('Could not read this image'));
    reader.readAsDataURL(file);
});

const loadImage = (file: File) => new Promise<HTMLImageElement>((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const image = new Image();
    image.onload = () => {
        URL.revokeObjectURL(url);
        resolve(image);
    };
    image.onerror = () => {
        URL.revokeObjectURL(url);
        reject(new Error('Could not read this image. Please choose a JPG, PNG or WebP file.'));
    };
    image.src = url;
});

/** Returns a data URL that fits the API's image limit, downscaling large photos to JPEG. */
export async function compressImageFile(file: File): Promise<string> {
    if (file.size <= KEEP_AS_IS_BYTES && KEEP_AS_IS_TYPES.has(file.type)) {
        return readAsDataUrl(file);
    }

    const image = await loadImage(file);
    const canvas = document.createElement('canvas');
    let result = '';
    for (const step of STEPS) {
        const size = fitWithin(image.naturalWidth || image.width, image.naturalHeight || image.height, step.maxDimension);
        canvas.width = size.width;
        canvas.height = size.height;
        const context = canvas.getContext('2d');
        if (!context) throw new Error('Could not process this image');
        // JPEG has no transparency; a QR code needs a light background.
        context.fillStyle = '#ffffff';
        context.fillRect(0, 0, size.width, size.height);
        context.imageSmoothingQuality = 'high';
        context.drawImage(image, 0, 0, size.width, size.height);
        result = canvas.toDataURL('image/jpeg', step.quality);
        if (dataUrlBytes(result) <= TARGET_BYTES) break;
    }
    return result;
}
