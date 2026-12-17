import { Injectable, UnauthorizedException } from '@nestjs/common';
import { AuthGuard } from '@nestjs/passport';
import type { Request, Response } from 'express';

export const SESSION_COOKIE = 'ticketing_session';

export function writeSession(response: Response, token: string) {
  const payload = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8')) as { exp: number };
  response.cookie(SESSION_COOKIE, token, {
    ...sessionCookieOptions(),
    expires: new Date(payload.exp * 1000),
  });
}

// Activity renews a session, but never past this long after the login itself.
export const SESSION_MAX_AGE_SECONDS = 12 * 60 * 60;

export function sessionLifetimeSeconds(setting?: string): number {
  const match = /^([1-9]\d*)([smhd])$/.exec(setting || '');
  if (!match) return 30 * 60;
  const units: Record<string, number> = { s: 1, m: 60, h: 3600, d: 86400 };
  return Math.min(30 * 60, Number(match[1]) * units[match[2]]);
}

export function sessionCookieOptions() {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === 'production',
    sameSite: 'lax' as const,
    path: '/',
  };
}

export function readSession(request: Request): string | null {
  const token: unknown = request.cookies?.[SESSION_COOKIE];
  return typeof token === 'string' ? token : null;
}

@Injectable()
export class OptionalSessionGuard extends AuthGuard('jwt') {
  handleRequest<T>(error: unknown, user: T): T {
    if (error && !(error instanceof UnauthorizedException)) throw error;
    return user;
  }
}
