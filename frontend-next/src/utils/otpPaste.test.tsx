import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it } from 'vitest';
import { handleOtpPaste, parsePastedOtp } from './otpPaste';

const Boxes = () => {
    const [digits, setDigits] = useState(['', '', '', '', '', '']);
    return (
        <div>
            {digits.map((digit, index) => (
                <input
                    key={index}
                    aria-label={`digit-${index}`}
                    maxLength={1}
                    value={digit}
                    onChange={() => { }}
                    onPaste={(e) => handleOtpPaste(e, setDigits)}
                />
            ))}
        </div>
    );
};

const paste = (element: Element, text: string) =>
    fireEvent.paste(element, { clipboardData: { getData: () => text } });

describe('OTP paste', () => {
    it('accepts a six digit code with or without separators', () => {
        expect(parsePastedOtp('123456')).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(parsePastedOtp(' 123 456 ')).toEqual(['1', '2', '3', '4', '5', '6']);
        expect(parsePastedOtp('123-456')).toEqual(['1', '2', '3', '4', '5', '6']);
    });

    it('ignores text that is not a full code', () => {
        expect(parsePastedOtp('12345')).toBeNull();
        expect(parsePastedOtp('1234567')).toBeNull();
        expect(parsePastedOtp('12a456')).toBeNull();
    });

    it('fills every box and focuses the last one', () => {
        render(<Boxes />);
        paste(screen.getByLabelText('digit-0'), '907531');

        const values = screen.getAllByRole('textbox').map(input => (input as HTMLInputElement).value);
        expect(values).toEqual(['9', '0', '7', '5', '3', '1']);
        expect(screen.getByLabelText('digit-5')).toHaveFocus();
    });
});
