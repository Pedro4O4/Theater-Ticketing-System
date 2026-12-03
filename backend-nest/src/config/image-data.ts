import { BadRequestException } from '@nestjs/common';

const maxBytes = 3 * 1024 * 1024;
const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

export function assertImageData(value: unknown): asserts value is string {
  const invalid = () => new BadRequestException('Image must be PNG, JPEG, or WebP and at most 3 MB');
  if (typeof value !== 'string' || value.length > Math.ceil(maxBytes / 3) * 4 + 30) throw invalid();
  const match = /^data:image\/(png|jpe?g|webp);base64,([A-Za-z0-9+/]+={0,2})$/i.exec(value);
  if (!match) throw invalid();

  const [, mime, encoded] = match;
  const bytes = Buffer.from(encoded, 'base64');
  if (bytes.length > maxBytes || bytes.toString('base64') !== encoded) throw invalid();
  const type = mime.toLowerCase();
  const matches = type === 'png'
    ? bytes.subarray(0, 8).equals(pngSignature)
    : type === 'webp'
      ? bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP'
      : bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255;
  if (!matches) throw invalid();
}

export function assertOptionalImageData(value: unknown): void {
  if (value !== undefined && value !== null && value !== '') assertImageData(value);
}

export function assertImageReference(value: unknown): void {
  if (value === undefined || value === null || value === '') return;
  if (typeof value !== 'string') throw new BadRequestException('Invalid image');
  if (value.startsWith('data:')) return assertImageData(value);
  if (/^(?:\/uploads\/)?[a-z\d_-]+\.(?:png|jpe?g|webp)$/i.test(value)) return;
  try {
    const url = new URL(value);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return;
  } catch {
    // Invalid references are handled below.
  }
  throw new BadRequestException('Invalid image');
}
