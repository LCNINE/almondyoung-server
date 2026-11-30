import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, IsNotEmpty, IsString, Max, MaxLength, Min } from 'class-validator';

function optionalInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return Number.NaN;

  return Number(value);
}

export class ReservationOrderCandidatesQueryDto {
  @ApiProperty({ description: '고객 주문번호 또는 채널 주문 ID', maxLength: 255 })
  @Transform(({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @IsNotEmpty()
  @MaxLength(255)
  orderNo!: string;

  @ApiPropertyOptional({ minimum: 1, maximum: 100, default: 20 })
  @Transform(({ value }) => optionalInteger(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20;

  @ApiPropertyOptional({ minimum: 0, maximum: 10000, default: 0 })
  @Transform(({ value }) => optionalInteger(value))
  @IsInt()
  @Min(0)
  @Max(10000)
  offset = 0;
}
