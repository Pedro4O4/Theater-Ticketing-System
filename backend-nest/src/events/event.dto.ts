import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsISO8601, IsMongoId, IsNumber, IsOptional, IsString,
  Matches, MaxLength, Min, ValidateIf, ValidateNested,
} from 'class-validator';

class EventSeatDto {
  @IsString()
  @MaxLength(80)
  @Matches(/^[^<>]*$/, { message: 'Row names cannot contain < or >' })
  row: string;

  @Type(() => Number)
  @IsNumber({ maxDecimalPlaces: 0 })
  @Min(1)
  seatNumber: number;

  @IsOptional()
  @IsIn(['main', 'balcony'])
  section?: string;

  @IsOptional()
  @IsString()
  @MaxLength(120)
  seatLabel?: string;
}

export class EventFieldsDto {
  @IsOptional() @IsString() @MaxLength(160) title?: string;
  @IsOptional() @IsString() @MaxLength(10_000) description?: string;
  @IsOptional() @IsISO8601() date?: string;
  @IsOptional() @IsISO8601() cancellationDeadline?: string;
  @IsOptional() @Matches(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/) startTime?: string;
  @IsOptional() @Matches(/^(?:(?:[01]\d|2[0-3]):[0-5]\d)?$/) endTime?: string;
  @IsOptional() @IsString() @MaxLength(1000) location?: string;
  @IsOptional() @IsString() @MaxLength(40) category?: string;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(0) ticketPrice?: number;
  @IsOptional() @Type(() => Number) @IsNumber({ maxDecimalPlaces: 0 }) @Min(0) totalTickets?: number;
  @IsOptional() @IsString() image?: string;
  @IsOptional() @IsMongoId() theater?: string;
  @IsOptional() @IsIn([true, false, 'true', 'false']) hasTheaterSeating?: string | boolean;
  @IsOptional() @IsIn([true, false, 'true', 'false', '1', '0', 'yes', 'no', 'on', 'off'])
  requiresOrganizerApproval?: string | boolean;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) paymentDeadlineMinutes?: number;
  @IsOptional() @Type(() => Number) @IsNumber() @Min(1) seatHoldDeadlineMinutes?: number;

  // The service supports arrays or JSON strings for these two legacy fields.
  @IsOptional() @ValidateIf((_object, value: unknown) => typeof value !== 'string')
  @IsArray() @ArrayMaxSize(4)
  seatPricing?: unknown[] | string;

  @IsOptional() @ValidateIf((_object, value: unknown) => typeof value !== 'string')
  @IsArray() @ArrayMaxSize(10_000)
  seatConfig?: unknown[] | string;

  @IsOptional() @IsArray() @ArrayMaxSize(10_000)
  @ValidateNested({ each: true }) @Type(() => EventSeatDto)
  preBookedSeats?: EventSeatDto[];
}

export class UpdateEventDto extends EventFieldsDto {
  @IsOptional() @IsIn(['approved', 'pending', 'declined']) status?: string;
  @IsOptional() @IsString() @MaxLength(1000) venue?: string;
  @IsOptional() @IsString() imageUrl?: string;
}

export class TarallayHistoryDto {
  @IsBoolean() tarallayHistory: boolean;
}

export class VerifyDeletionDto {
  @IsMongoId() eventId: string;
  @Matches(/^\d{6}$/) otp: string;
}
