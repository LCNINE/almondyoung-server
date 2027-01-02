import { ApiProperty } from '@nestjs/swagger';
import { Transform } from 'class-transformer';
import { IsIn, IsOptional, IsString, Matches } from 'class-validator';
import { UUID_PATTERN } from '../../stock-projection/dto/stock-summary-by-group.dto';

export const SHELF_HISTORY_KINDS = ['all', 'usual', 'move'] as const;
export type ShelfHistoryKind = (typeof SHELF_HISTORY_KINDS)[number];

const toLowerCase = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.toLowerCase() : value);

export class ShelfHistoryQueryDto {
  @ApiProperty({ description: 'SKU ID' })
  @Transform(toLowerCase)
  @Matches(UUID_PATTERN)
  skuId: string;

  @ApiProperty({ description: '창고 ID' })
  @Transform(toLowerCase)
  @Matches(UUID_PATTERN)
  warehouseId: string;

  @ApiProperty({ enum: SHELF_HISTORY_KINDS, required: false, default: 'all' })
  @IsOptional()
  @IsIn(SHELF_HISTORY_KINDS)
  kind: ShelfHistoryKind = 'all';

  @ApiProperty({ description: '앞 쪽 응답의 nextCursor', required: false })
  @IsOptional()
  @IsString()
  cursor?: string;
}

export class ShelfHistoryItemDto {
  @ApiProperty()
  id: string;

  @ApiProperty({ enum: ['usual', 'move'], description: 'usual 정해진 선반 변경, move 물건 옮김' })
  kind: Exclude<ShelfHistoryKind, 'all'>;

  @ApiProperty()
  occurredAt: string;

  @ApiProperty({ type: String, nullable: true })
  fromCode: string | null;

  @ApiProperty({ type: String, nullable: true })
  toCode: string | null;

  @ApiProperty({ type: Number, nullable: true, description: '옮긴 수량. 정해진 선반 변경은 null' })
  quantity: number | null;

  @ApiProperty({ type: String, nullable: true })
  actorId: string | null;
}

export class ShelfHistoryResponseDto {
  @ApiProperty({ type: [ShelfHistoryItemDto] })
  items: ShelfHistoryItemDto[];

  @ApiProperty({ type: String, nullable: true })
  nextCursor: string | null;
}
