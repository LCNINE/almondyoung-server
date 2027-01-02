import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { IsBoolean, IsIn, IsInt, IsISO8601, IsOptional, IsString, IsUUID, Matches, Max, MaxLength, Min } from 'class-validator';

export const CHANNEL_VARIANT_LINK_STATUSES = ['all', 'linked', 'unlinked'] as const;
export const CHANNEL_VARIANT_EXPOSURES = ['all', 'active', 'inactive'] as const;
export const CHANNEL_VARIANT_SOLD_OUT_FILTERS = ['all', 'sold_out', 'selling'] as const;
export const CHANNEL_VARIANT_KEYWORD_TYPES = [
  'product_name',
  'sku',
  'channel_item_id',
  'channel_item_name',
  'variant_id',
] as const;
export const CHANNEL_VARIANT_SORTS = ['product_name', 'recent'] as const;

export type ChannelVariantLinkStatus = (typeof CHANNEL_VARIANT_LINK_STATUSES)[number];
export type ChannelVariantExposure = (typeof CHANNEL_VARIANT_EXPOSURES)[number];
export type ChannelVariantSoldOutFilter = (typeof CHANNEL_VARIANT_SOLD_OUT_FILTERS)[number];
export type ChannelVariantKeywordType = (typeof CHANNEL_VARIANT_KEYWORD_TYPES)[number];
export type ChannelVariantSort = (typeof CHANNEL_VARIANT_SORTS)[number];

const DATE_ONLY = /^\d{4}-\d{2}-\d{2}$/;
const toBool = ({ value }: { value: unknown }) => (value === undefined || value === '' ? undefined : value === 'true');
const trimmed = ({ value }: { value: unknown }) => (typeof value === 'string' ? value.trim() || undefined : value);

export class ChannelVariantListQueryDto {
  @ApiProperty({ description: '판매 채널 ID' })
  @IsUUID()
  salesChannelId: string;

  @ApiPropertyOptional({ enum: CHANNEL_VARIANT_LINK_STATUSES, default: 'all' })
  @IsOptional()
  @IsIn(CHANNEL_VARIANT_LINK_STATUSES)
  linkStatus: ChannelVariantLinkStatus = 'all';

  @ApiPropertyOptional({ enum: CHANNEL_VARIANT_EXPOSURES, default: 'all' })
  @IsOptional()
  @IsIn(CHANNEL_VARIANT_EXPOSURES)
  exposure: ChannelVariantExposure = 'all';

  @ApiPropertyOptional({ enum: CHANNEL_VARIANT_SOLD_OUT_FILTERS, default: 'all' })
  @IsOptional()
  @IsIn(CHANNEL_VARIANT_SOLD_OUT_FILTERS)
  soldOut: ChannelVariantSoldOutFilter = 'all';

  @ApiPropertyOptional({ description: '판매 가능 재고가 1 이상인 품목만', type: Boolean })
  @IsOptional()
  @Transform(toBool)
  @IsBoolean()
  inStockOnly?: boolean;

  @ApiPropertyOptional({ description: '상품 분류 ID' })
  @IsOptional()
  @IsUUID()
  categoryId?: string;

  @ApiPropertyOptional({ description: '상품 등록일 시작(KST, YYYY-MM-DD)' })
  @IsOptional()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true, strictSeparator: true })
  createdFrom?: string;

  @ApiPropertyOptional({ description: '상품 등록일 끝(KST, YYYY-MM-DD, 그날 포함)' })
  @IsOptional()
  @Matches(DATE_ONLY)
  @IsISO8601({ strict: true, strictSeparator: true })
  createdTo?: string;

  @ApiPropertyOptional({ enum: CHANNEL_VARIANT_KEYWORD_TYPES, default: 'product_name' })
  @IsOptional()
  @IsIn(CHANNEL_VARIANT_KEYWORD_TYPES)
  keywordType: ChannelVariantKeywordType = 'product_name';

  @ApiPropertyOptional({ description: '검색어' })
  @IsOptional()
  @Transform(trimmed)
  @IsString()
  @MaxLength(255)
  keyword?: string;

  @ApiPropertyOptional({ enum: CHANNEL_VARIANT_SORTS, default: 'product_name' })
  @IsOptional()
  @IsIn(CHANNEL_VARIANT_SORTS)
  sort: ChannelVariantSort = 'product_name';

  @ApiPropertyOptional({ default: 50, minimum: 1, maximum: 200 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(200)
  limit: number = 50;

  @ApiPropertyOptional({ default: 0, minimum: 0 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(0)
  offset: number = 0;
}

export class ChannelVariantListingDto {
  @ApiProperty()
  id: string;

  @ApiProperty()
  channelItemId: string;

  @ApiProperty({ nullable: true, type: String })
  channelItemName: string | null;

  @ApiProperty({ nullable: true, type: String })
  channelOptionName: string | null;

  @ApiProperty({ nullable: true, type: Number })
  channelPrice: number | null;

  @ApiProperty({ nullable: true, type: String })
  channelProductUrl: string | null;

  @ApiProperty()
  isActive: boolean;
}

export class ChannelVariantRowDto {
  @ApiProperty()
  variantId: string;

  @ApiProperty()
  masterId: string;

  @ApiProperty()
  productName: string;

  @ApiProperty({ nullable: true, type: String, description: '품목 이름, 없으면 옵션 값 이름' })
  optionName: string | null;

  @ApiProperty({ nullable: true, type: String, description: 'SKU' })
  variantCode: string | null;

  @ApiProperty({ nullable: true, type: Number, description: '우리 판매가' })
  basePrice: number | null;

  @ApiProperty({ nullable: true, type: Number, description: '판매 가능 재고' })
  sellableQuantity: number | null;

  @ApiProperty()
  soldOut: boolean;

  @ApiProperty()
  productCreatedAt: string;

  @ApiProperty({ type: ChannelVariantListingDto, nullable: true, description: '이 채널 리스팅, 없으면 null' })
  listing: ChannelVariantListingDto | null;
}

export class ChannelVariantListResponseDto {
  @ApiProperty({ type: [ChannelVariantRowDto] })
  items: ChannelVariantRowDto[];

  @ApiProperty()
  total: number;

  @ApiProperty({ description: '같은 조건에서 이 채널 리스팅이 없는 줄 수' })
  unlinkedCount: number;
}
