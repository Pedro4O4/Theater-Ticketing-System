import { describe, expect, it } from 'vitest';
import { getImageUrl } from './imageHelper';

describe('getImageUrl', () => {
    it('keeps the same-origin versioned image endpoint used by event lists', () => {
        expect(getImageUrl('/api/v1/event/65f1c0ffee/image?v=1734400000000'))
            .toBe('/api/v1/event/65f1c0ffee/image?v=1734400000000');
    });

    it('keeps data URLs used by detail and edit views', () => {
        expect(getImageUrl('data:image/webp;base64,UklGRg==')).toBe('data:image/webp;base64,UklGRg==');
    });

    it('keeps absolute URLs and normalizes legacy upload paths', () => {
        expect(getImageUrl('https://images.example.com/a.jpg')).toBe('https://images.example.com/a.jpg');
        expect(getImageUrl('uploads\\poster.jpg')).toBe('/uploads/poster.jpg');
    });

    it('falls back when there is no image', () => {
        expect(getImageUrl(null)).toBe('/placeholder-image.jpg');
        expect(getImageUrl('')).toBe('/placeholder-image.jpg');
    });
});
