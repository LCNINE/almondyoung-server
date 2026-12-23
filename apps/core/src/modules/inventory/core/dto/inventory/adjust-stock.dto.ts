import {
  IsUUID,
  IsNotEmpty,
  IsInt,
  Min,
  Max,
  NotEquals,
  IsString,
  IsObject,
  IsOptional,
  ValidateNested,
} from 'class-validator';
import { Type } from 'class-transformer';
import { WarehouseOperationDto } from '../../services/warehouse-operation-contract';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { RepeatCheckDto } from './repeat-check.dto';

export class AdjustStockDto extends WarehouseOperationDto {
  @ApiProperty({ description: 'SKU ID' })
  @IsUUID()
  @IsNotEmpty()
  skuId: string;

  @ApiProperty({ description: '창고 ID' })
  @IsUUID()
  @IsNotEmpty()
  warehouseId: string;

  @ApiProperty({ description: '위치 ID', required: false })
  @IsUUID()
  @IsOptional()
  locationId?: string;

  @ApiProperty({ description: '변경할 수량(양수=가산, 음수=감산)' })
  @IsInt()
  @Min(-Number.MAX_SAFE_INTEGER)
  @Max(Number.MAX_SAFE_INTEGER)
  @NotEquals(0)
  @IsNotEmpty()
  delta: number;

  @ApiProperty({ description: '조정 사유' })
  @IsString()
  @IsNotEmpty()
  reason: string;

  @ApiProperty({
    description: '이 위치 ON_HAND 가 이 수일 때만 조정한다. 다르면 409 STOCK_QUANTITY_CHANGED',
    required: false,
  })
  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(Number.MAX_SAFE_INTEGER)
  expectedQuantity?: number;

  @ApiPropertyOptional({
    description:
      '보내면 감산일 때, 최근 60분 안에 같은 창고·상품·수량의 다른 출고가 있으면 반영하지 않고 409 RECENT_SAME_STOCK_CHANGE',
    type: RepeatCheckDto,
  })
  @IsOptional()
  @IsObject()
  @ValidateNested()
  @Type(() => RepeatCheckDto)
  repeatCheck?: RepeatCheckDto;
}
