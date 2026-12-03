import { Injectable, NotFoundException, UnauthorizedException } from '@nestjs/common';
import { PassportStrategy } from '@nestjs/passport';
import { Strategy } from 'passport-jwt';
import { readSession } from './session';
import { ConfigService } from '@nestjs/config';
import { UsersService } from '../users/users.service';

@Injectable()
export class JwtStrategy extends PassportStrategy(Strategy) {
    constructor(
        private configService: ConfigService,
        private usersService: UsersService,
    ) {
        super({
            jwtFromRequest: readSession,
            algorithms: ['HS256'],
            ignoreExpiration: false,
            secretOrKey: configService.get<string>('JWT_SECRET')!,
        });
    }

    async validate(payload: any) {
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
        return user;
    }
}
