import { IsIn, IsMongoId, IsOptional, IsString, Length, MaxLength } from 'class-validator';

export class ScanTicketDto {
  @IsString()
  @Length(1, 200)
  qrData: string;

  @IsOptional()
  @IsMongoId()
  eventId?: string;

  @IsIn(['main', 'balcony'])
  section: 'main' | 'balcony';

  // Identifies one decoded QR, so a retry of the same request gets the original answer.
  @IsOptional()
  @IsString()
  @MaxLength(64)
  requestId?: string;
}
