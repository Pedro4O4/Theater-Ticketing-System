import { IsEmail, IsOptional, IsString, Length, Matches, MaxLength } from 'class-validator';

export class EmailDto {
  @IsEmail()
  @MaxLength(254)
  email: string;
}

export class LoginDto {
  // Scanner usernames use the same field, with a dollar-sign prefix.
  @IsString()
  @Length(1, 254)
  email: string;

  @IsString()
  @Length(1, 128)
  password: string;
}

export class RegisterDto extends EmailDto {
  @IsString()
  @Length(3, 30)
  name: string;

  @IsString()
  @Length(6, 72)
  password: string;

  @IsOptional()
  @Matches(/^(?:01\d{9})?$/)
  phone?: string;
}

export class VerifyEmailDto extends EmailDto {
  @Matches(/^\d{6}$/)
  otp: string;
}

export class VerifyRegistrationDto extends VerifyEmailDto {
  @IsString()
  @Length(1, 128)
  password: string;
}

export class NewPasswordDto extends EmailDto {
  @IsString()
  @Length(1, 128)
  currentPassword: string;

  @IsString()
  @Length(6, 72)
  newPassword: string;
}

export class ResetPasswordDto extends VerifyEmailDto {
  @IsString()
  @Length(6, 72)
  newPassword: string;
}
