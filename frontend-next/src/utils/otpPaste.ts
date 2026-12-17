import type { ClipboardEvent } from 'react';

/** Returns the digits of a pasted code, or null when the text is not a full code. */
export const parsePastedOtp = (text: string, length = 6): string[] | null => {
    const compact = text.replace(/[\s-]/g, '');
    if (compact.length !== length || !/^\d+$/.test(compact)) return null;
    return compact.split('');
};

/**
 * onPaste handler for a row of single-digit inputs: a full pasted code fills every
 * box and moves focus to the last one.
 */
export const handleOtpPaste = (
    event: ClipboardEvent<HTMLInputElement>,
    setDigits: (digits: string[]) => void,
    length = 6,
): void => {
    const digits = parsePastedOtp(event.clipboardData.getData('text'), length);
    if (!digits) return;
    event.preventDefault();
    setDigits(digits);
    const inputs = event.currentTarget.parentElement?.querySelectorAll('input');
    inputs?.[length - 1]?.focus();
};
