import { Type } from 'class-transformer';
import {
  ArrayMaxSize, ArrayMinSize, IsArray, IsBoolean, IsIn, IsInt, IsMongoId, IsNumber,
  IsOptional, IsString, Matches, MaxLength, Min, MinLength, ValidateNested,
} from 'class-validator';

class SeatDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  row: string;

  @IsInt()
  @Min(1)
  seatNumber: number;

  @IsIn(['main', 'balcony'])
  section: 'main' | 'balcony' = 'main';

  @IsOptional()
  @IsString()
  @MaxLength(120)
  seatLabel?: string;
}

class HoldSeatDto extends SeatDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  attendeeFirstName?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  attendeeLastName?: string;

  @IsOptional()
  @Matches(/^(?:01\d{9})?$/)
  attendeePhone?: string;
}

class AttendeeSeatDto extends SeatDto {
  @IsString()
  @MinLength(1)
  @MaxLength(80)
  attendeeFirstName: string;

  @IsString()
  @MinLength(1)
  @MaxLength(80)
  attendeeLastName: string;

  @Matches(/^01\d{9}$/)
  attendeePhone: string;

  // Legacy client input is accepted. Pricing is derived from the event on the server.
  @IsOptional()
  @IsNumber()
  price?: number;
}

export class HoldSeatsDto {
  @IsMongoId()
  eventId: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => HoldSeatDto)
  seats: HoldSeatDto[];
}

export class CreateBookingDto {
  @IsMongoId()
  eventId: string;

  @IsOptional()
  @IsMongoId()
  holdId?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  numberOfTickets?: number;

  @IsOptional()
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(10)
  @ValidateNested({ each: true })
  @Type(() => AttendeeSeatDto)
  selectedSeats?: AttendeeSeatDto[];
}

export class CancelSeatsDto {
  @IsOptional()
  @IsArray()
  @ArrayMaxSize(1000)
  @IsString({ each: true })
  @MaxLength(120, { each: true })
  seatKeys?: string[];

  @IsOptional()
  @IsBoolean()
  cancelAll?: boolean;
}

export class RequestCancellationDto extends CancelSeatsDto {
  @IsOptional()
  @IsString()
  @MaxLength(1000)
  reason?: string;
}
