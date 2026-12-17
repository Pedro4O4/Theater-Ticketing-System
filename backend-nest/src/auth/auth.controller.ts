import { Controller, Post, Body, HttpCode, HttpStatus, Req, Res, UseGuards } from '@nestjs/common';
import { AuthService } from './auth.service';
import { BookingsService } from '../bookings/bookings.service';
import type { Response } from 'express';
import { Throttle } from '@nestjs/throttler';
import { EmailDto, LoginDto, NewPasswordDto, RegisterDto, ResetPasswordDto, VerifyRegistrationDto } from './auth.dto';
import { OptionalSessionGuard, SESSION_COOKIE, sessionCookieOptions, writeSession } from './session';

@Controller('api/v1/auth')
export class AuthController {
    constructor(
        private authService: AuthService,
        private bookingsService: BookingsService,
    ) { }

    @Post('register')
    @Throttle({ default: { limit: 5, ttl: 60_000 } })
    async register(@Body() registerDto: RegisterDto) {
        const data = await this.authService.register(registerDto);
        return { success: true, data };
    }

    @Post('verify-registration')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async verifyRegistration(@Body() { email, otp, password }: VerifyRegistrationDto) {
        const data = await this.authService.verifyRegistration(email, otp, password);
        return { success: true, data };
    }

    @Post('login')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async login(@Body() loginDto: LoginDto, @Res({ passthrough: true }) res: Response) {
        const { token, ...data } = await this.authService.login(loginDto);
        writeSession(res, token);
        return { success: true, data };
    }

    @Post('logout')
    @HttpCode(HttpStatus.OK)
    @UseGuards(OptionalSessionGuard)
    async logout(@Req() req: any, @Res({ passthrough: true }) res: Response) {
        const opts = sessionCookieOptions();
        try {
            if (req.user) await this.bookingsService.releaseAllUserHolds(req.user._id.toString());
        } finally {
            res.clearCookie(SESSION_COOKIE, opts);
            res.clearCookie('token', opts);
        }
        return { success: true, message: 'Logged out successfully' };
    }

    @Post('forget-password')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 5, ttl: 60_000 } })
    async forgetPassword(@Body() { email }: EmailDto) {
        const data = await this.authService.forgetPassword(email);
        return { success: true, data };
    }

    @Post('reset-password')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async resetPassword(@Body() resetDto: ResetPasswordDto) {
        const data = await this.authService.resetPassword(resetDto);
        return { success: true, data };
    }

    // Route alias for frontend
    @Post('verify-otp')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async verifyOtp(@Body() resetDto: ResetPasswordDto) {
        const data = await this.authService.resetPassword(resetDto);
        return { success: true, data };
    }

    // Step 1: Admin-created user submits their new password
    @Post('submit-password')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 5, ttl: 60_000 } })
    async submitNewPassword(@Body() submitDto: NewPasswordDto) {
        const result = await this.authService.submitNewPassword(submitDto);
        return { success: true, data: result };
    }

    // Step 2: Verify OTP and activate account
    @Post('verify-activate')
    @HttpCode(HttpStatus.OK)
    @Throttle({ default: { limit: 15, ttl: 60_000 } })
    async verifyAndActivate(@Body() verifyDto: ResetPasswordDto, @Res({ passthrough: true }) res: Response) {
        const { token, ...data } = await this.authService.verifyAndActivate(verifyDto);
        writeSession(res, token);
        return { success: true, data };
    }
}
