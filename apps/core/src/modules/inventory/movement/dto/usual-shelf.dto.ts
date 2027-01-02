import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsInt,
  IsObject,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';

export const POSTGRES_INTEGER_MAX = 2_147_483_647;

export class UsualShelfMoveDto {
  @ApiProperty({ description: '지금 재고가 있는 선반 ID' })
  @Matches(UUID_PATTERN)
  fromLocationId: string;

  @ApiProperty({ description: '새 선반으로 옮길 수량', minimum: 1 })
  @IsInt()
  @Min(1)
  @Max(POSTGRES_INTEGER_MAX)
  quantity: number;
}

export class ChangeUsualShelfDto {
  @ApiProperty({ enum: [2] })
  @Equals(2)
  contractVersion: number;

  @ApiProperty({ description: '요청 멱등 키 — 같은 작업의 재시도는 같은 값을 쓴다', maxLength: 90 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(90)
  idempotencyKey: string;

  @ApiProperty({ description: 'SKU ID' })
  @Matches(UUID_PATTERN)
  skuId: string;

  @ApiProperty({ description: '창고 ID' })
  @Matches(UUID_PATTERN)
  warehouseId: string;

  @ApiProperty({ description: '새 선반 ID' })
  @Matches(UUID_PATTERN)
  toLocationId: string;

  @ApiProperty({
    type: [UsualShelfMoveDto],
    description: '함께 옮길 재고 — 새 선반과 시스템 자리를 뺀 이 창고의 정상 재고 전부. 비우면 정해진 선반만 바꾼다.',
  })
  @IsArray()
  @ArrayMaxSize(200)
  @IsObject({ each: true })
  @ValidateNested({ each: true })
  @Type(() => UsualShelfMoveDto)
  moves: UsualShelfMoveDto[];
}

export class ChangeUsualShelfResponseDto {
  @ApiProperty({ description: '정해진 선반이 바뀌었다. 이미 그 선반이어서 물건만 옮겼으면 false' })
  changed: boolean;

  @ApiProperty({ description: '옮긴 수량 합' })
  movedQuantity: number;

  @ApiProperty({ description: '새 선반 번호' })
  toCode: string;
}
