import { createHmac, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';

export const otpLifetimeMs = 10 * 60_000;
export const otpResendMs = 60_000;
export const otpMaxAttempts = 5;

function digest(secret: string, context: string[], salt: string, code: string): Buffer {
  return createHmac('sha256', secret)
    .update(JSON.stringify(['ticketing-otp-v1', context, salt, code]))
    .digest();
}

export function newOtp(secret: string, context: string[]) {
  const code = String(randomInt(100_000, 1_000_000));
  const salt = randomBytes(16).toString('hex');
  return {
    code,
    fields: {
      otp: `${salt}:${digest(secret, context, salt, code).toString('hex')}`,
      otpAttempts: 0,
      otpExpires: new Date(Date.now() + otpLifetimeMs),
    },
  };
}

export function otpMatches(secret: string, context: string[], saved: string, code: string): boolean {
  if (!/^[\da-f]{32}:[\da-f]{64}$/.test(saved) || !/^\d{6}$/.test(code)) return false;
  const [salt, hash] = saved.split(':');
  return timingSafeEqual(digest(secret, context, salt, code), Buffer.from(hash, 'hex'));
}

export function canIssueOtp() {
  return {
    $or: [
      { otpExpires: { $exists: false } },
      { otpExpires: null },
      { otpExpires: { $lte: new Date(Date.now() + otpLifetimeMs - otpResendMs) } },
    ],
  };
}

export function unusedOtp(otp: string) {
  return {
    otp,
    otpExpires: { $gt: new Date() },
    otpAttempts: { $lt: otpMaxAttempts },
  };
}
