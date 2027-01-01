import { ApiProperty } from '@nestjs/swagger';
import {
  IsString,
  IsOptional,
  IsUUID,
  IsNumber,
  IsUrl,
  IsArray,
  IsEnum,
  IsIn,
  IsBoolean,
  IsPositive,
  IsInt,
  Min,
  MinLength,
  ValidateNested,
  ArrayUnique,
  Matches,
} from 'class-validator';
import { Type } from 'class-transformer';
import { OptionDiffDto } from './option-diff.dto';
import { ProductInfoDto } from './product-info.dto';

export class UpdateProductMasterDto {
  @ApiProperty({
    description: '제품 마스터 이름',
    minLength: 1,
    required: false,
  })
  @IsOptional()
  @IsString()
  @MinLength(1)
  name?: string;

  @ApiProperty({ description: '제품 설명', required: false })
  @IsOptional()
  @IsString()
  description?: string;

  @ApiProperty({ description: '공급처 ID (suppliers.id)', required: false, nullable: true })
  @IsOptional()
  @IsUUID()
  supplierId?: string | null;

  @ApiProperty({ description: '공급가 (매입 단가, 원)', required: false, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  supplyPrice?: number | null;

  @ApiProperty({ description: '시장가 (정가, 원)', required: false, nullable: true })
  @IsOptional()
  @IsInt()
  @Min(0)
  marketPrice?: number | null;

  @ApiProperty({
    description: '카테고리 ID 배열 (기존 카테고리를 모두 대체)',
    type: [String],
    required: false,
  })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  categoryIds?: string[];

  @ApiProperty({
    description: '주 카테고리 ID',
    required: false,
  })
  @IsOptional()
  @IsUUID()
  primaryCategoryId?: string;

  @ApiProperty({ description: '브랜드명', required: false })
  @IsOptional()
  @IsString()
  brand?: string;

  // basePrice removed - 가격은 pricing rules API로 설정

  @ApiProperty({ description: '제품 이미지 URL 배열', type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsUrl({}, { each: true })
  images?: string[];

  @ApiProperty({ description: '제품 속성 (키-값 쌍)', required: false })
  @IsOptional()
  attributes?: Record<string, any>;

  @ApiProperty({
    description: '제품 상태',
    enum: ['active', 'inactive', 'draft'],
    required: false,
  })
  @IsOptional()
  @IsEnum(['active', 'inactive', 'draft'])
  status?: 'active' | 'inactive' | 'draft';

  @ApiProperty({
    description: '배송 유형 (physical: 배송비 부과 / digital: 배송 불필요·배송비 면제)',
    enum: ['physical', 'digital'],
    required: false,
  })
  @IsOptional()
  @IsEnum(['physical', 'digital'])
  fulfillmentKind?: 'physical' | 'digital';

  @ApiProperty({
    description: "배송비 그룹 코드. 비우거나 null 이면 기본 그룹('default')이 적용된다.",
    required: false,
    nullable: true,
    example: 'meal',
  })
  @IsOptional()
  @IsString()
  @Matches(/^[a-z0-9][a-z0-9-]{0,49}$/, { message: 'shippingGroupCode 는 영소문자·숫자·하이픈 50자 이내여야 합니다.' })
  shippingGroupCode?: string | null;

  // ========== 이미지 관련 필드 ==========

  @ApiProperty({ description: '썸네일 파일 ID (file-service)', required: false })
  @IsOptional()
  @IsUUID()
  thumbnailFileId?: string;

  @ApiProperty({ description: '부가 이미지 파일 ID 배열 (최대 5개, file-service)', type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsUUID(undefined, { each: true })
  additionalImageFileIds?: string[];

  // ========== 마케팅/SEO 필드 ==========

  @ApiProperty({ description: '마케팅 태그', type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  tags?: string[];

  @ApiProperty({ description: 'SEO 제목', required: false })
  @IsOptional()
  @IsString()
  seoTitle?: string;

  @ApiProperty({ description: 'SEO 설명', required: false })
  @IsOptional()
  @IsString()
  seoDescription?: string;

  @ApiProperty({ description: 'SEO 키워드', type: [String], required: false })
  @IsOptional()
  @IsArray()
  @IsString({ each: true })
  seoKeywords?: string[];

  @ApiProperty({ description: '상품 상세설명 HTML', required: false })
  @IsOptional()
  @IsString()
  descriptionHtml?: string;

  @ApiProperty({
    description: '상세설명 모양. photo 면 사진 중심, null 이면 글을 그대로 보여 준다.',
    enum: ['photo'],
    required: false,
    nullable: true,
  })
  @IsOptional()
  @IsIn(['photo'])
  descriptionLayout?: 'photo' | null;

  // ========== 구매 제한 및 특별 가격 필드 ==========

  @ApiProperty({ description: '도매회원 전용 여부', required: false })
  @IsOptional()
  @IsBoolean()
  isWholesaleOnly?: boolean;

  @ApiProperty({
    description: '멤버십가 비공개 여부 (비회원에게 멤버십가 숨김 — 상품 노출·구매 제한 아님)',
    required: false,
  })
  @IsOptional()
  @IsBoolean()
  hideMembershipPriceForNonMembers?: boolean;

  @ApiProperty({ description: '멤버십 회원 전용 노출 여부 (비회원 목록·검색·상세에서 숨김)', required: false })
  @IsOptional()
  @IsBoolean()
  isVisibleToMembersOnly?: boolean;

  @ApiProperty({ description: '해외직구 상품 여부 (체크아웃 시 개인통관고유부호 필수)', required: false })
  @IsOptional()
  @IsBoolean()
  isOverseas?: boolean;

  @ApiProperty({ description: '추가 상품 전용 여부 (상품 목록·카테고리·검색에서만 숨긴다. 상세 페이지와 장바구니는 그대로 동작)', required: false })
  @IsOptional()
  @IsBoolean()
  isAddonOnly?: boolean;

  @ApiProperty({
    description: '스토어프론트 «상품정보» 표에 표시할 값. null 이면 표를 통째로 비운다.',
    type: ProductInfoDto,
    required: false,
    nullable: true,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => ProductInfoDto)
  productInfo?: ProductInfoDto | null;

  @ApiProperty({
    description: 'Deprecated. hideMembershipPriceForNonMembers를 사용하세요.',
    required: false,
    deprecated: true,
  })
  @IsOptional()
  @IsBoolean()
  isMembershipOnly?: boolean;

  @ApiProperty({
    description: '옵션 변경사항',
    type: OptionDiffDto,
    required: false,
  })
  @IsOptional()
  @ValidateNested()
  @Type(() => OptionDiffDto)
  optionDiff?: OptionDiffDto;

  @ApiProperty({
    description: '태그 값 ID 배열 (기존 태그를 모두 대체)',
    type: [String],
    required: false,
    example: ['550e8400-e29b-41d4-a716-446655440000'],
  })
  @IsOptional()
  @IsArray()
  @ArrayUnique({ message: 'Tag value IDs must be unique' })
  @IsUUID(undefined, { each: true })
  tagValueIds?: string[];
}
