import { IsBoolean, IsEmail, IsEnum, IsIn, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';
import { UserRole } from './schemas/user.schema';

class ContactDto {
  @IsOptional()
  @IsEmail()
  @MaxLength(254)
  email?: string;

  @IsOptional()
  @Matches(/^(?:01\d{9})?$/)
  phone?: string;

  @IsOptional()
  @Matches(/^(?:\d{11})?$/)
  instapayNumber?: string;

  @IsOptional()
  @Matches(/^(?:https?:\/\/[^\s]+)?$/i)
  @MaxLength(2048)
  instapayLink?: string;

  @IsOptional()
  @IsString()
  instapayQR?: string;
}

export class UpdateProfileDto extends ContactDto {
  @IsOptional()
  @IsString()
  @Length(3, 30)
  name?: string;

  @IsOptional()
  @IsString()
  profilePicture?: string;

  // Required by the service when the email address changes.
  @IsOptional()
  @IsString()
  @MaxLength(128)
  currentPassword?: string;
}

export class CreateManagedUserDto extends ContactDto {
  @IsString()
  @Length(3, 30)
  name: string;

  @IsString()
  @Length(6, 72)
  password: string;

  @IsIn([UserRole.ADMIN, UserRole.ORGANIZER, UserRole.SCANNER])
  role: UserRole;

  @IsOptional()
  @IsString()
  @Length(1, 100)
  username?: string;
}

export class UpdateRoleDto {
  @IsEnum(UserRole)
  role: UserRole;
}

export class BlockUserDto {
  @IsBoolean()
  isBlocked: boolean;
}

export class UpdateLanguageDto {
  @IsIn(['en', 'ar'])
  language: 'en' | 'ar';
}
