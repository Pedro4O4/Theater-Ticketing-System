import {
    Injectable,
    NotFoundException,
    BadRequestException,
    ConflictException,
} from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, QueryFilter } from 'mongoose';
import { canIssueOtp, unusedOtp } from '../auth/otp';
import { assertOptionalImageData } from '../config/image-data';
import type { CreateManagedUserDto, UpdateProfileDto } from './user.dto';
import { User, UserDocument, UserRole } from './schemas/user.schema';
import * as bcrypt from 'bcryptjs';

@Injectable()
export class UsersService {
    constructor(@InjectModel(User.name) private userModel: Model<UserDocument>) { }

    async create(user: Partial<User>): Promise<UserDocument> {
        const newUser = new this.userModel(user);
        return newUser.save();
    }

    async findOneByEmail(email: string): Promise<UserDocument | null> {
        if (!email) return null;
        const lowerEmail = email.toLowerCase();
        return this.userModel.findOne({ 
            email: { $regex: new RegExp(`^${lowerEmail.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') } 
        }).exec();
    }

    async findOneByUsername(username: string): Promise<UserDocument | null> {
        if (!username) return null;
        const escapedUsername = username.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        return this.userModel.findOne({
            username: { $regex: new RegExp(`^${escapedUsername}$`, 'i') },
        }).exec();
    }

    async findById(id: string): Promise<UserDocument> {
        const user = await this.userModel.findById(id).exec();
        if (!user) {
            throw new NotFoundException('User not found');
        }
        return user;
    }

    toPublicUser(user: UserDocument): Record<string, unknown> {
        const data = user.toObject();
        delete data.password;
        delete data.otp;
        delete data.otpExpires;
        delete data.otpAttempts;
        return data;
    }

    async findPublicById(id: string): Promise<Record<string, unknown>> {
        return this.toPublicUser(await this.findById(id));
    }

    async findAll(): Promise<UserDocument[]> {
        return this.userModel.find().select('-password -otp -otpExpires').exec();
    }

    async issueOtp(
        user: UserDocument,
        purpose: NonNullable<User['otpPurpose']>,
        fields: { otp: string; otpExpires: Date; otpAttempts: number },
    ): Promise<boolean> {
        const result = await this.userModel.updateOne(
            { _id: user._id, email: user.email, password: user.password, isBlocked: { $ne: true }, ...canIssueOtp() },
            { $set: { ...fields, otpPurpose: purpose } },
        );
        return result.modifiedCount === 1;
    }

    async checkOtp(
        user: UserDocument,
        purpose: NonNullable<User['otpPurpose']>,
        matches: boolean,
        changes: Partial<User>,
        revokeSessions: boolean,
    ): Promise<UserDocument | null> {
        if (!user.otp) return null;
        const filter: QueryFilter<UserDocument> = {
            _id: user._id, email: user.email, isBlocked: { $ne: true },
            otpPurpose: purpose, ...unusedOtp(user.otp),
        };
        if (!matches) {
            await this.userModel.updateOne(filter, { $inc: { otpAttempts: 1 } });
            return null;
        }
        return this.userModel.findOneAndUpdate(filter, {
            $set: { ...changes, otpPurpose: null },
            $unset: { otp: 1, otpExpires: 1, otpAttempts: 1 },
            ...(revokeSessions ? { $inc: { tokenVersion: 1 } } : {}),
        }, { returnDocument: 'after' }).exec();
    }

    async updateRole(id: string, role: string): Promise<UserDocument> {
        const user = await this.userModel
            .findByIdAndUpdate(id, { role }, { returnDocument: 'after', runValidators: true })
            .select('-password -otp -otpExpires')
            .exec();
        if (!user) {
            throw new NotFoundException('User not found');
        }
        return user;
    }

    async delete(id: string): Promise<void> {
        const result = await this.userModel.findByIdAndDelete(id).exec();
        if (!result) {
            throw new NotFoundException('User not found');
        }
    }

    async updateProfile(id: string, updateDto: UpdateProfileDto): Promise<UserDocument> {
        const { name, email, phone, profilePicture, instapayNumber, instapayLink, instapayQR, currentPassword } = updateDto;
        assertOptionalImageData(profilePicture);
        assertOptionalImageData(instapayQR);

        const user = await this.userModel.findById(id).exec();
        if (!user) {
            throw new NotFoundException('User not found');
        }

        const emailChanged = !!email && email.toLowerCase() !== user.email?.toLowerCase();
        if (emailChanged) {
            // 400 rather than 401: the session itself is valid.
            if (!currentPassword) {
                throw new BadRequestException('Enter your current password to change your email address');
            }
            if (!(await bcrypt.compare(currentPassword, user.password))) {
                throw new BadRequestException('Current password is incorrect');
            }
            const existingUser = await this.userModel.findOne({ email: email.toLowerCase() }).exec();
            if (existingUser) {
                throw new BadRequestException('Email already in use');
            }
        }

        if (name) user.name = name;
        if (email) user.email = email.toLowerCase();
        if (phone !== undefined) {
            if (phone && !/^01\d{9}$/.test(phone)) {
                throw new BadRequestException('Phone number must be 11 digits starting with 01');
            }
            user.set('phone', phone);
        }
        if (profilePicture !== undefined) user.set('profilePicture', profilePicture);
        if (instapayNumber !== undefined) user.set('instapayNumber', instapayNumber);
        if (instapayLink !== undefined) user.set('instapayLink', instapayLink);
        if (instapayQR !== undefined) {
            user.set('instapayQR', instapayQR);
            user.markModified('instapayQR');
        }

        return await user.save();
    }

    async updateLanguage(id: string, language: 'en' | 'ar'): Promise<UserDocument> {
        if (!['en', 'ar'].includes(language)) {
            throw new BadRequestException('Invalid language. Allowed values: en, ar');
        }
        const user = await this.userModel
            .findByIdAndUpdate(id, { language }, { returnDocument: 'after' })
            .select('-password -otp -otpExpires')
            .exec();
        if (!user) throw new NotFoundException('User not found');
        return user;
    }

    async createUserByAdmin(createDto: CreateManagedUserDto): Promise<UserDocument> {
        const { email, password, name, role, phone, instapayNumber, instapayLink, instapayQR, username } = createDto;
        assertOptionalImageData(instapayQR);
        if (bcrypt.truncates(password)) throw new BadRequestException('Password exceeds 72 UTF-8 bytes');

        // Allow Admin, Organizer, or Scanner roles
        if (role !== UserRole.ADMIN && role !== UserRole.ORGANIZER && role !== UserRole.SCANNER) {
            throw new BadRequestException('Admin can only create Admin, Organizer, or Scanner accounts');
        }

        // Scanner uses username, others use email
        if (role === UserRole.SCANNER) {
            if (!username) {
                throw new BadRequestException('Scanner accounts require a username');
            }
            const sanitizedUsername = username.startsWith('$') ? username.substring(1) : username;
            const existingScanner = await this.findOneByUsername(sanitizedUsername);
            if (existingScanner) {
                throw new ConflictException('Scanner with this username already exists');
            }

            const hashedPassword = await bcrypt.hash(password, 10);

            // Generate a dummy email to prevent MongoDB E11000 duplicate key error on null emails
            const dummyEmail = `scanner_${sanitizedUsername}_${Date.now()}@system.local`;

            const newScanner = new this.userModel({
                name,
                username: sanitizedUsername,
                email: dummyEmail,
                password: hashedPassword,
                role: UserRole.SCANNER,
                isVerified: true,
                requiresPasswordChange: false,
            });
            return newScanner.save();
        }

        // Regular admin/organizer creation (email-based)
        if (!email) throw new BadRequestException('Email is required');
        const existingUser = await this.findOneByEmail(email);
        if (existingUser) {
            throw new ConflictException('User with this email already exists');
        }

        const hashedPassword = await bcrypt.hash(password, 10);

        const newUserPayload: any = {
            name,
            email: email.toLowerCase(),
            password: hashedPassword,
            role: role,
            isVerified: false, // Requires OTP verification
            requiresPasswordChange: true, // Must set own password on first login
        };
        if (phone) {
            if (!/^01\d{9}$/.test(phone)) {
                throw new BadRequestException('Phone number must be 11 digits starting with 01');
            }
            newUserPayload.phone = phone;
        }
        if (instapayNumber) newUserPayload.instapayNumber = instapayNumber;
        if (instapayLink) newUserPayload.instapayLink = instapayLink;
        if (instapayQR) newUserPayload.instapayQR = instapayQR;

        const newUser = new this.userModel(newUserPayload);

        return newUser.save();
    }

    async blockUser(id: string, isBlocked: boolean): Promise<UserDocument> {
        const user = await this.userModel
            .findByIdAndUpdate(id, { isBlocked }, { returnDocument: 'after' })
            .select('-password -otp -otpExpires')
            .exec();
        if (!user) {
            throw new NotFoundException('User not found');
        }
        return user;
    }
}
