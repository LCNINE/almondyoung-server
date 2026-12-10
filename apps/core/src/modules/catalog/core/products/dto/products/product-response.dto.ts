import { ApiProperty } from '@nestjs/swagger';
import { ProductMasterEntity } from '../entities/master.entity';
import { ProductVersionDto } from '../entities/master-version.entity';
import { ProductImageDto } from './product-image.dto';
import { ProductInfoDto } from '../masters/product-info.dto';

export class PriceSummaryDto {
  @ApiProperty({ description: '최소 일반가' })
  minBasePrice: number;

  @ApiProperty({ description: '최대 일반가' })
  maxBasePrice: number;

  @ApiProperty({ description: '최소 멤버십가' })
  minMembershipPrice: number;

  @ApiProperty({ description: '최대 멤버십가' })
  maxMembershipPrice: number;

  @ApiProperty({ description: '도매가 존재 여부' })
  hasTieredPrices: boolean;
}

export class ProductDto {
  @ApiProperty({ description: 'Version ID' })
  id: string;

  @ApiProperty({ description: 'Master ID' })
  masterId: string;

  @ApiProperty({ description: 'Version number' })
  version: number;

  @ApiProperty({ description: 'Version status', enum: ['draft', 'inactive', 'active'] })
  status: string;

  @ApiProperty({ description: '제품명' })
  name: string;

  @ApiProperty({ description: '제품 설명', nullable: true })
  description: string | null;

  @ApiProperty({ description: '브랜드', nullable: true })
  brand: string | null;

  @ApiProperty({ description: '썸네일', nullable: true })
  thumbnail: string | null;

  @ApiProperty({
    description: '제품 이미지 목록',
    type: [ProductImageDto],
    required: false,
    nullable: true,
  })
  images: ProductImageDto[] | null;

  @ApiProperty({ description: 'SEO 제목', nullable: true })
  seoTitle: string | null;

  @ApiProperty({ description: 'SEO 설명', nullable: true })
  seoDescription: string | null;

  @ApiProperty({ description: 'SEO 키워드', type: [String], nullable: true })
  seoKeywords: string[] | null;

  @ApiProperty({ description: '제품 타입' })
  productType: string;

  @ApiProperty({ description: '제품 코드', nullable: true })
  productCode: string | null;

  @ApiProperty({ description: '도매회원 전용 여부' })
  isWholesaleOnly: boolean;

  @ApiProperty({ description: '멤버십가 비공개 여부 (비회원에게 멤버십가 숨김 — 상품 노출·구매 제한 아님)' })
  hideMembershipPriceForNonMembers: boolean;

  @ApiProperty({ description: '멤버십 회원 전용 노출 여부 (비회원 목록·검색·상세에서 숨김)' })
  isVisibleToMembersOnly: boolean;

  @ApiProperty({ description: '해외직구 상품 여부 (체크아웃 시 개인통관고유부호 필수)' })
  isOverseas: boolean;

  @ApiProperty({ description: '추가 상품 전용 여부' })
  isAddonOnly: boolean;

  @ApiProperty({ description: '스토어프론트 «상품정보» 표', type: ProductInfoDto, nullable: true })
  productInfo: ProductInfoDto | null;

  @ApiProperty({
    description: 'Deprecated. hideMembershipPriceForNonMembers를 사용하세요.',
    deprecated: true,
  })
  isMembershipOnly: boolean;

  @ApiProperty({ description: '생성일시' })
  createdAt: string;

  @ApiProperty({ description: '수정일시' })
  updatedAt: string;

  @ApiProperty({ description: '삭제일시', nullable: true })
  deletedAt: string | null;

  @ApiProperty({
    description: '가격 요약 (일반가/멤버십가 최소·최대, 도매가 여부)',
    type: PriceSummaryDto,
    nullable: true,
  })
  priceSummary: PriceSummaryDto | null;
}

export class ProductListItemDto {
  @ApiProperty({ description: 'Version ID' })
  id: string;

  @ApiProperty({ description: 'Master ID' })
  masterId: string;

  @ApiProperty({ description: '제품명' })
  name: string;

  @ApiProperty({ description: '썸네일', nullable: true })
  thumbnail: string | null;

  @ApiProperty({ description: '제품 상태' })
  status: string;

  @ApiProperty({ description: '생성일시' })
  createdAt: string;
}

export class ProductListResponseDto {
  @ApiProperty({ description: '제품 목록', type: [ProductListItemDto] })
  data: ProductListItemDto[];

  @ApiProperty({ description: '페이지 번호' })
  page: number;

  @ApiProperty({ description: '페이지당 아이템 수' })
  limit: number;

  @ApiProperty({ description: '전체 아이템 수' })
  total: number;
}

export class MasterProductWithPrimaryVersionDto extends ProductMasterEntity {
  @ApiProperty({ description: '주 버전', type: ProductVersionDto, nullable: true })
  primaryVersion: ProductVersionDto | null;
}

export class VariantPreviewDto {
  @ApiProperty({ description: '품목 ID' })
  variantId: string;

  @ApiProperty({ description: '품목명. 수동 지정값이 없으면 옵션값 표시명을 이어 만든 이름.' })
  name: string;

  @ApiProperty({ description: '판매가. 가격 캐시가 아직 없으면 null.', nullable: true })
  basePrice: number | null;

  @ApiProperty({ description: '멤버십가. 가격 캐시가 아직 없으면 null.', nullable: true })
  membershipPrice: number | null;

  @ApiProperty({ description: '품목 상태', example: 'active' })
  status: string;

  @ApiProperty({
    description: 'SKU 연결 상태. linked=재고 연결됨, unlinked=연결 안 됨(주문이 매칭 대기로 남는다), void=재고를 쓰지 않음',
    enum: ['linked', 'unlinked', 'void'],
  })
  skuLinkState: 'linked' | 'unlinked' | 'void';

  @ApiProperty({ description: '연결된 SKU 종류 수. linked 가 아니면 0' })
  skuCount: number;
}

export class ProductSummaryDto {
  @ApiProperty({ description: '마스터 상품 ID' })
  masterId: string;

  @ApiProperty({ description: '상품 버전 ID' })
  versionId: string;

  @ApiProperty({ description: '상품명' })
  name: string;

  @ApiProperty({ description: '썸네일 이미지 URL', nullable: true })
  thumbnail: string | null;

  @ApiProperty({ description: '브랜드', nullable: true })
  brand: string | null;

  @ApiProperty({
    description: '품번코드 (product_code). 목록의 사람이 읽는 식별자 — masterId(UUID)와 다르다.',
    nullable: true,
  })
  productCode: string | null;

  @ApiProperty({ description: '공급가 (supply_price). 매입 단가.', nullable: true })
  supplyPrice: number | null;

  // 이름은 inventory BC(suppliers)에 있어 여기서 조인하지 않는다 — 호출자가 공급처 목록으로 매핑한다.
  @ApiProperty({ description: '공급처 ID', nullable: true })
  supplierId: string | null;

  @ApiProperty({ description: '멤버십가 비공개 여부 (비회원에게 멤버십가 숨김 — 상품 노출·구매 제한 아님)' })
  hideMembershipPriceForNonMembers: boolean;

  @ApiProperty({ description: '멤버십 회원 전용 노출 여부 (비회원 목록·검색·상세에서 숨김)' })
  isVisibleToMembersOnly: boolean;

  @ApiProperty({ description: '해외직구 상품 여부 (체크아웃 시 개인통관고유부호 필수)' })
  isOverseas: boolean;

  @ApiProperty({ description: '추가 상품 전용 여부' })
  isAddonOnly: boolean;

  @ApiProperty({
    description: 'Deprecated. hideMembershipPriceForNonMembers를 사용하세요.',
    deprecated: true,
  })
  isMembershipOnly: boolean;

  @ApiProperty({ description: '상품 상태', enum: ['draft', 'inactive', 'active'] })
  status: string;

  @ApiProperty({ description: '생성일시 (ISO 8601 형식)', example: '2025-12-05T10:30:00.000Z' })
  createdAt: string;

  @ApiProperty({ description: '수정일시 (ISO 8601 형식)', example: '2025-12-05T10:30:00.000Z' })
  updatedAt: string;

  @ApiProperty({ description: '옵션 그룹 이름 리스트' })
  optionGroupNames: string[];

  @ApiProperty({ description: '변형 개수' })
  variantCount: number;

  @ApiProperty({
    description:
      '품목 미리보기. 목록 화면에서 품목명·가격을 펼쳐 보여주기 위한 값으로, 상품당 상한이 있어 variantCount 보다 적을 수 있다.',
    type: [VariantPreviewDto],
  })
  variantPreviews: VariantPreviewDto[];

  @ApiProperty({
    description: '가격 요약 (일반가/멤버십가 최소·최대, 도매가 여부)',
    type: PriceSummaryDto,
    nullable: true,
  })
  priceSummary: PriceSummaryDto | null;

  @ApiProperty({
    description: '품절 집계 (active 버전 품목 기준): none=판매가능, partial=부분품절, all=전체품절',
    enum: ['none', 'partial', 'all'],
  })
  soldOutState: 'none' | 'partial' | 'all';

  @ApiProperty({ description: 'SKU 가 연결 안 된 품목 수 (미리보기 상한과 무관하게 전 품목 기준)' })
  unlinkedVariantCount: number;
}
