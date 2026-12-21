import { describe, expect, it } from 'vitest';
import { isLink } from './home-utils';

describe('isLink', () => {
  it('spots a pasted map link', () => {
    expect(isLink('https://share.google/nfqVl8NauEh6R9nyU')).toBe(true);
    expect(isLink('  http://maps.example/abc')).toBe(true);
    expect(isLink('www.example.com/venue')).toBe(true);
  });

  it('leaves a normal venue name alone', () => {
    expect(isLink('مسرح كنيسة الملاك بطوسون')).toBe(false);
    expect(isLink('Main stage')).toBe(false);
    expect(isLink('Hall near https://example.com')).toBe(false);
  });
});
