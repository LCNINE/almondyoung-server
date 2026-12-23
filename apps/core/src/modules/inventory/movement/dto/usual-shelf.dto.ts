import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  Equals,
  IsArray,
  IsInt,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';

const POSTGRES_INTEGER_MAX = 2_147_483_647;

export class UsualShelfMoveDto {
  @ApiProperty({ description: '지금 재고가 있는 선반 ID' })
  @IsUUID()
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
  @IsUUID()
  skuId: string;

  @ApiProperty({ description: '창고 ID' })
  @IsUUID()
  warehouseId: string;

  @ApiProperty({ description: '새 선반 ID' })
  @IsUUID()
  toLocationId: string;

  @ApiProperty({ type: [UsualShelfMoveDto], description: '함께 옮길 재고. 비우면 정해진 선반만 바꾼다.' })
  @IsArray()
  @ArrayMaxSize(200)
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
