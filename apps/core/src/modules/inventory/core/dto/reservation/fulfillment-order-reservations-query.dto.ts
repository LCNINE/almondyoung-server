import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsInt, Max, Min } from 'class-validator';

function optionalInteger(value: unknown): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^(0|[1-9]\d*)$/.test(value)) return Number.NaN;

  return Number(value);
}

export class FulfillmentOrderReservationsQueryDto {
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
