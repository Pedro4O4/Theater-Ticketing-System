import { newOtp, otpMatches } from './otp';

describe('OTP verification', () => {
  it('stores a digest and binds the code to its account and purpose', () => {
    const key = 'fixture-only-key';
    const challenge = newOtp(key, ['reset', 'fixture-account']);
    expect(challenge.code).toMatch(/^\d{6}$/);
    expect(challenge.fields.otp).not.toBe(challenge.code);
    expect(otpMatches(key, ['reset', 'fixture-account'], challenge.fields.otp, challenge.code)).toBe(true);
    expect(otpMatches(key, ['activation', 'fixture-account'], challenge.fields.otp, challenge.code)).toBe(false);
    expect(otpMatches(key, ['reset', 'fixture-account'], challenge.code, challenge.code)).toBe(false);
  });
});
