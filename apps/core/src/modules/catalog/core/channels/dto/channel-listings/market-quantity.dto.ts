import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsNotEmpty, IsString, Min, ValidateNested } from 'class-validator';
import type { MarketQuantityReason } from '../../market-quantity';

/** 마켓은 팔았는데 core 에 아직 판매주문이 없는 수량 */
export class PendingMarketItemDto {
  @ApiProperty({ description: '팔린 채널의 site' })
  @IsString()
  @IsNotEmpty()
  channelCode: string;

  @ApiProperty({ description: '채널 상품 id (리스팅의 channelItemId)' })
  @IsString()
  @IsNotEmpty()
  channelItemId: string;

  @ApiProperty()
  @IsInt()
  @Min(1)
  quantity: number;
}

export class MarketQuantityRequestDto {
  @ApiProperty({ description: '수량을 받을 채널의 site' })
  @IsString()
  @IsNotEmpty()
  channelCode: string;

  /** 필수다 — 빠뜨린 호출이 조용히 «뺄 것 없음»이 되면 팔린 재고가 마켓에서 되살아난다. 없으면 `[]` 를 보낸다. */
  @ApiProperty({ type: [PendingMarketItemDto] })
  @IsArray()
  @ValidateNested({ each: true })
  @Type(() => PendingMarketItemDto)
  pendingItems: PendingMarketItemDto[];
}

export class MarketQuantityItemDto {
  @ApiProperty()
  channelItemId: string;

  @ApiProperty()
  variantId: string;

  @ApiProperty({ type: Number, nullable: true, description: 'null 이면 보내지 않는다 — 0(품절)과 다르다' })
  quantity: number | null;

  @ApiProperty({ type: String })
  reason: MarketQuantityReason;
}

export class MarketQuantityResponseDto {
  @ApiProperty({ type: [MarketQuantityItemDto] })
  items: MarketQuantityItemDto[];
}
