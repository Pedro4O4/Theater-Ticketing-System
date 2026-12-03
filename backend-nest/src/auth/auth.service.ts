import {
    Injectable, UnauthorizedException, ConflictException, BadRequestException,
    ForbiddenException, HttpException, HttpStatus,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { JwtService } from '@nestjs/jwt';
import { UsersService } from '../users/users.service';
import { MailService } from '../mail/mail.service';
import { PendingRegistration, PendingRegistrationDocument } from './schemas/pending-registration.schema';
import * as bcrypt from 'bcryptjs';
import { UserDocument, UserRole } from '../users/schemas/user.schema';
import { LoginDto, NewPasswordDto, RegisterDto, ResetPasswordDto } from './auth.dto';
import { canIssueOtp, newOtp, otpMatches, unusedOtp } from './otp';

@Injectable()
export class AuthService {
    constructor(
        private usersService: UsersService,
        private jwtService: JwtService,
        private mailService: MailService,
        @InjectModel(PendingRegistration.name)
        private pendingModel: Model<PendingRegistrationDocument>,
        private config: ConfigService,
    ) { }

    private get otpKey() {
        return this.config.getOrThrow<string>('JWT_SECRET');
    }

    private async hashPassword(password: string): Promise<string> {
        if (bcrypt.truncates(password)) {
            throw new BadRequestException('Password exceeds 72 UTF-8 bytes');
        }
        return bcrypt.hash(password, 10);
    }

    async register({ email: inputEmail, password, name, phone }: RegisterDto) {
        const email = inputEmail.toLowerCase();
        if (await this.usersService.findOneByEmail(email)) {
            throw new ConflictException('User already exists');
        }

        const challenge = newOtp(this.otpKey, ['register', email]);
        const now = new Date();
        try {
            await this.pendingModel.updateOne(
                { email, ...canIssueOtp() },
                { $set: { name, email, phone: phone || '', password: await this.hashPassword(password),
                    ...challenge.fields, createdAt: now, updatedAt: now } },
                { upsert: true, timestamps: false, overwriteImmutable: true },
            );
        } catch (error) {
            if ((error as { code?: number }).code === 11000) {
                throw new HttpException('Wait before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
            }
            throw error;
        }
        await this.mailService.sendVerificationOTP(email, challenge.code);
        return { message: 'Registration initiated. Please verify your email with the OTP sent.' };
    }

    async verifyRegistration(inputEmail: string, otp: string) {
        const email = inputEmail.toLowerCase();
        const pending = await this.pendingModel.findOne({ email }).exec();
        const invalid = () => new BadRequestException('Invalid or expired OTP');
        if (pending) {
            const filter = { _id: pending._id, ...unusedOtp(pending.otp) };
            if (!otpMatches(this.otpKey, ['register', email], pending.otp, otp)) {
                await this.pendingModel.updateOne(filter, { $inc: { otpAttempts: 1 } });
                throw invalid();
            }
            const claimed = await this.pendingModel.findOneAndDelete(filter).exec();
            if (!claimed) throw invalid();
            await this.usersService.create({
                name: claimed.name, email, phone: claimed.phone, password: claimed.password,
                role: UserRole.STANDARD, isVerified: true,
            });
        } else {
            const user = await this.usersService.findOneByEmail(email);
            if (!user || user.requiresPasswordChange || user.isVerified) throw invalid();
            await this.consumeUserOtp(user, 'verification', otp, { isVerified: true });
        }
        return { message: 'Registration completed successfully' };
    }

    async login({ email, password }: LoginDto) {
        let user: UserDocument | null;
        if (email.startsWith('$')) {
            user = await this.usersService.findOneByUsername(email.slice(1)) ??
                await this.usersService.findOneByUsername(email);
        } else {
            user = await this.usersService.findOneByEmail(email.toLowerCase());
        }
        if (!user || !(await bcrypt.compare(password, user.password))) {
            throw new UnauthorizedException('Invalid login credentials');
        }
        if (user.isBlocked) {
            throw new ForbiddenException('Your account has been blocked. Please contact support.');
        }
        if (user.role !== UserRole.SCANNER && user.requiresPasswordChange) {
            throw new ForbiddenException({
                message: 'Please set your own password.', requiresPasswordChange: true, email: user.email,
            });
        }
        if (!user.isVerified) {
            await this.issueUserOtp(user, 'verification');
            throw new ForbiddenException({
                message: 'Account not verified. Check your email for the verification code.',
                requiresVerification: true,
            });
        }
        return this.authResult(user, 'Login successful');
    }

    async forgetPassword(email: string) {
        const user = await this.usersService.findOneByEmail(email.toLowerCase());
        if (user && !user.isBlocked && !user.requiresPasswordChange && user.role !== UserRole.SCANNER) {
            await this.issueUserOtp(user, 'reset');
        }
        return { message: 'If the account is eligible, a password reset code was sent.' };
    }

    async resetPassword({ email, otp, newPassword }: ResetPasswordDto) {
        const user = await this.usersService.findOneByEmail(email.toLowerCase());
        if (!user || user.requiresPasswordChange) throw new BadRequestException('Invalid or expired OTP');
        await this.consumeUserOtp(user, 'reset', otp, { password: await this.hashPassword(newPassword) }, true);
        return { message: 'Password reset successfully' };
    }

    async submitNewPassword({ email, currentPassword, newPassword }: NewPasswordDto) {
        const user = await this.usersService.findOneByEmail(email.toLowerCase());
        if (!user || user.isBlocked || !user.requiresPasswordChange ||
            !(await bcrypt.compare(currentPassword, user.password))) {
            throw new UnauthorizedException('Invalid temporary password');
        }
        if (bcrypt.truncates(newPassword)) throw new BadRequestException('Password exceeds 72 UTF-8 bytes');
        const sent = await this.issueUserOtp(user, 'activation', newPassword);
        if (!sent) throw new HttpException('Wait before requesting another code', HttpStatus.TOO_MANY_REQUESTS);
        return { message: 'Please verify with the OTP sent to your email.', email: user.email };
    }

    async verifyAndActivate({ email, otp, newPassword }: ResetPasswordDto) {
        const user = await this.usersService.findOneByEmail(email.toLowerCase());
        if (!user || !user.requiresPasswordChange) throw new BadRequestException('Invalid or expired OTP');
        const activated = await this.consumeUserOtp(user, 'activation', otp, {
            password: await this.hashPassword(newPassword), isVerified: true, requiresPasswordChange: false,
        }, true, newPassword);
        return this.authResult(activated, 'Account activated successfully!');
    }

    private async issueUserOtp(
        user: UserDocument,
        purpose: 'verification' | 'activation' | 'reset',
        password = '',
    ) {
        const challenge = newOtp(this.otpKey, [purpose, String(user._id), user.email, password]);
        if (!(await this.usersService.issueOtp(user, purpose, challenge.fields))) return false;
        if (purpose === 'reset') {
            await this.mailService.sendPasswordResetOTP(user.email, challenge.code);
        } else {
            await this.mailService.sendVerificationOTP(user.email, challenge.code);
        }
        return true;
    }

    private async consumeUserOtp(
        user: UserDocument,
        purpose: 'verification' | 'activation' | 'reset',
        code: string,
        changes: Parameters<UsersService['checkOtp']>[3],
        revokeSessions = false,
        password = '',
    ) {
        const context = [purpose, String(user._id), user.email, password];
        const matches = otpMatches(this.otpKey, context, user.otp || '', code);
        const result = await this.usersService.checkOtp(user, purpose, matches, changes, revokeSessions);
        if (!result) throw new BadRequestException('Invalid or expired OTP');
        return result;
    }

    private authResult(user: UserDocument, message: string) {
        const token = this.jwtService.sign({
            sub: user._id, role: user.role, tokenVersion: user.tokenVersion ?? 0,
        });
        return {
            message, token,
            user: {
                _id: user._id,
                name: user.role === UserRole.SCANNER ? `$${user.name}` : user.name,
                email: user.email || '',
                role: user.role,
                phone: user.phone,
                profilePicture: user.profilePicture,
                instapayNumber: user.instapayNumber,
                instapayQR: user.instapayQR,
                instapayLink: user.instapayLink,
                username: user.username,
            },
        };
    }
}
