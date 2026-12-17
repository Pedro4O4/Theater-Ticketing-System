import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import { JwtService } from '@nestjs/jwt';
import type { Request } from 'express';
import { readSession, sessionLifetimeSeconds, SESSION_MAX_AGE_SECONDS, writeSession } from './session';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        private configService: ConfigService,
        private usersService: UsersService,
        private jwtService: JwtService,
    ) {
        super({
            passReqToCallback: true,
            jwtFromRequest: readSession,
            algorithms: ['HS256'],
            ignoreExpiration: false,
            secretOrKey: configService.get<string>('JWT_SECRET')!,
        });
    }

    async validate(req: Request, payload: any) {
        const user = await this.usersService.findById(payload.sub).catch((error: unknown) => {
            if (error instanceof NotFoundException) throw new UnauthorizedException();
            throw error;
        });
        if (!user) {
            throw new UnauthorizedException();
        }
        if (user.isBlocked || !user.isVerified) {
            throw new UnauthorizedException();
        }
        if (Number(payload.tokenVersion ?? 0) !== Number(user.tokenVersion ?? 0)) {
            throw new UnauthorizedException();
        }
        this.renewSession(req, payload, user);
        return user;
    }

    /** Replaces the cookie once less than half of the token lifetime is left. */
    private renewSession(req: Request, payload: any, user: { role: string; tokenVersion?: number }) {
        const response = req.res;
        if (!response || response.headersSent || /\/auth\/logout\/?$/i.test(req.path)) return;

        const loginAt = Number(payload.loginAt ?? payload.iat);
        const expiresAt = Number(payload.exp);
        if (!Number.isFinite(loginAt) || !Number.isFinite(expiresAt)) return;

        const now = Math.floor(Date.now() / 1000);
        const lifetime = sessionLifetimeSeconds(this.configService.get<string>('JWT_EXPIRES_IN'));
        if (expiresAt - now > lifetime / 2) return;
        const expiresIn = Math.min(lifetime, loginAt + SESSION_MAX_AGE_SECONDS - now);
        if (now + expiresIn <= expiresAt) return;

        writeSession(response, this.jwtService.sign(
            { sub: payload.sub, role: user.role, tokenVersion: user.tokenVersion ?? 0, loginAt },
            { expiresIn },
        ));
    }
}
