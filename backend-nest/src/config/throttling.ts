import type { ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import type { ThrottlerModuleOptions } from '@nestjs/throttler';
import { SESSION_COOKIE } from '../auth/session';

const credentialPath =
  /^\/api\/v1\/auth\/(?:login|register|verify-registration|forget-password|reset-password|verify-otp|submit-password|verify-activate)\/?$/i;

type TrackedRequest = {
  path?: string;
  ip?: string;
  headers: Record<string, string | string[] | undefined>;
  cookies?: Record<string, unknown>;
  body?: { email?: unknown };
};

/**
 * Best-effort address of the caller. The API sits behind proxies, so req.ip is
 * the same for many people; forwarded headers tell them apart but are
 * client-influenced. Use this only for coarse buckets: limits that protect an
 * account are keyed by the account.
 */
export function clientAddress(req: TrackedRequest): string {
  const first = (value: string | string[] | undefined) =>
    (Array.isArray(value) ? value[0] : value)?.split(',')[0]?.trim();
  const raw =
    first(req.headers['x-azure-clientip']) ||
    first(req.headers['x-forwarded-for']) ||
    req.ip ||
    'unknown';
  // App Service appends the source port to IPv4 addresses and to bracketed IPv6.
  const address =
    /^\[([^\]]+)\](?::\d+)?$/.exec(raw)?.[1] ??
    /^(\d+\.\d+\.\d+\.\d+):\d+$/.exec(raw)?.[1] ??
    raw;
  return address.slice(0, 64).toLowerCase();
}

export function isCredentialRequest(req: TrackedRequest): boolean {
  return credentialPath.test(req.path || '');
}

export function throttlerOptions(
  config: ConfigService,
): ThrottlerModuleOptions {
  const jwt = new JwtService();

  const tracker = (req: TrackedRequest): string => {
    if (isCredentialRequest(req)) {
      const email = req.body?.email;
      if (typeof email === 'string' && email.trim()) {
        return `account:${email.trim().toLowerCase()}`;
      }
    } else {
      const token = req.cookies?.[SESSION_COOKIE];
      if (typeof token === 'string') {
        try {
          const { sub } = jwt.verify<{ sub?: unknown }>(token, {
            secret: config.get<string>('JWT_SECRET'),
            algorithms: ['HS256'],
          });
          if (typeof sub === 'string' && sub) return `user:${sub}`;
        } catch {
          // Not a session issued by this server: tracked as an anonymous caller.
        }
      }
    }
    return `address:${clientAddress(req)}`;
  };

  return {
    throttlers: [
      // Route-level @Throttle limits override this entry.
      {
        name: 'default',
        ttl: 60_000,
        limit: 600,
        getTracker: (req) => tracker(req as TrackedRequest),
      },
      // Second, wider bucket so one source cannot cycle through many accounts.
      {
        name: 'client',
        ttl: 60_000,
        limit: 300,
        getTracker: (req) => `client:${clientAddress(req as TrackedRequest)}`,
        skipIf: (context: ExecutionContext) =>
          !isCredentialRequest(
            context.switchToHttp().getRequest<TrackedRequest>(),
          ),
      },
    ],
  };
}
