import { IsIn, IsMongoId, IsOptional, IsString, Length } from 'class-validator';

export class ScanTicketDto {
  @IsString()
  @Length(1, 200)
  qrData: string;

  @IsOptional()
  @IsMongoId()
  eventId?: string;

  @IsIn(['main', 'balcony'])
  section: 'main' | 'balcony';
}
