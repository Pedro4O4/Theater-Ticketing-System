import { Type } from 'class-transformer';
import {
  ArrayMaxSize, IsArray, IsBoolean, IsIn, IsInt, IsObject, IsOptional, IsString, Matches, Max, MaxLength, Min, ValidateNested,
} from 'class-validator';

class FloorDto {
  @IsOptional() @IsInt() @Min(0) @Max(100) rows?: number;
  @IsOptional() @IsInt() @Min(0) @Max(100) seatsPerRow?: number;
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsString({ each: true })
  @Matches(/^[^<>]*$/, { each: true, message: 'Row names cannot contain < or >' })
  rowLabels?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(100) @IsInt({ each: true }) aislePositions?: number[];
}

class LayoutDto {
  @IsOptional() @IsObject() stage?: Record<string, unknown>;
  @IsOptional() @ValidateNested() @Type(() => FloorDto) mainFloor?: FloorDto;
  @IsOptional() @IsBoolean() hasBalcony?: boolean;
  @IsOptional() @ValidateNested() @Type(() => FloorDto) balcony?: FloorDto;
  @IsOptional() @IsArray() @ArrayMaxSize(10_000) @IsString({ each: true }) removedSeats?: string[];
  @IsOptional() @IsArray() @ArrayMaxSize(10_000) @IsString({ each: true }) disabledSeats?: string[];
  @IsOptional() @IsObject() hCorridors?: Record<string, number>;
  @IsOptional() @IsObject() vCorridors?: Record<string, number>;
  @IsOptional() @IsObject() seatCategories?: Record<string, string>;
  @IsOptional() @IsArray() @ArrayMaxSize(500) @IsObject({ each: true }) labels?: Record<string, unknown>[];
}

class TheaterSeatDto {
  @IsString() @MaxLength(80) @Matches(/^[^<>]*$/, { message: 'Row names cannot contain < or >' }) row: string;
  @IsInt() @Min(1) @Max(100) seatNumber: number;
  @IsOptional() @IsIn(['main', 'balcony']) section?: string;
  @IsOptional() @IsIn(['standard', 'vip', 'premium', 'wheelchair', 'disabled']) seatType?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsString() @MaxLength(120) seatLabel?: string;
}

export class TheaterSeatConfigDto {
  @IsArray() @ArrayMaxSize(10_000)
  @ValidateNested({ each: true }) @Type(() => TheaterSeatDto)
  seatConfig: TheaterSeatDto[];
}

export class TheaterFieldsDto {
  @IsOptional() @IsString() @MaxLength(100) name?: string;
  @IsOptional() @IsString() @MaxLength(500) description?: string;
  @IsOptional() @ValidateNested() @Type(() => LayoutDto) layout?: LayoutDto;
  @IsOptional() @IsArray() @ArrayMaxSize(10_000)
  @ValidateNested({ each: true }) @Type(() => TheaterSeatDto)
  seatConfig?: TheaterSeatDto[];
  @IsOptional() @IsString() image?: string;
  @IsOptional() @IsBoolean() isActive?: boolean;
  @IsOptional() @IsInt() @Min(0) totalSeats?: number;
}
