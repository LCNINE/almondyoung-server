import { DateMapper } from '../../../common/mappers';
import { ProductMasterDto, OptionGroupDto, OptionValueDto, VariantDto } from '../dto/masters/master-response.dto';
import { PriceSummaryDto, ProductSummaryDto, VariantPreviewDto } from '../dto/products/product-response.dto';
import {
  ProductMasterVersionEntity,
  ProductOptionGroupEntity,
  ProductOptionValueEntity,
  ProductVariantEntity,
  SalesChannelEntity,
} from '../../../schema/catalog.schema.types';
import { ProductImageDto } from '../dto/products/product-image.dto';
import { ProductMasterWithVersion } from '../../../catalog.types';

/**
 * Mapper for ProductMaster DTOs
 * Handles Date to ISO 8601 string conversion
 */
export class ProductMasterMapper {
  /**
   * Map entity to ProductMasterDto
   */
  static toDto(entity: ProductMasterVersionEntity, images: ProductImageDto[]): ProductMasterDto {
    const hideMembershipPriceForNonMembers =
      entity.hideMembershipPriceForNonMembers ?? entity.isMembershipOnly ?? false;

    return {
      id: entity.id,
      name: entity.name,
      description: entity.description,
      brand: entity.brand,
      // tags and attributes removed - deprecated/deleted fields
      images: images,
      seoTitle: entity.seoTitle,
      seoDescription: entity.seoDescription,
      seoKeywords: entity.seoKeywords,
      status: entity.status,
      isWholesaleOnly: entity.isWholesaleOnly,
      hideMembershipPriceForNonMembers,
      isVisibleToMembersOnly: entity.isVisibleToMembersOnly ?? false,
      isOverseas: entity.isOverseas ?? false,
      isAddonOnly: entity.isAddonOnly ?? false,
      productInfo: entity.productInfo ?? null,
      isMembershipOnly: hideMembershipPriceForNonMembers,
      fulfillmentKind: entity.fulfillmentKind ?? 'physical',
      createdAt: DateMapper.toNotNullString(entity.createdAt),
      updatedAt: DateMapper.toNotNullString(entity.updatedAt),
      createdBy: entity.createdBy,
      updatedBy: entity.updatedBy,
    };
  }

  /**
   * Map entity to ProductSummaryDto
   */

  static toProductSummary(
    entity: ProductMasterWithVersion & {
      optionGroupNames: string[];
      variantCount: number;
      variantPreviews?: VariantPreviewDto[];
      thumbnail?: string | null; // product_images에서 가져온 primary 이미지 fileId
      priceSummary?: PriceSummaryDto | null;
      soldOutState?: 'none' | 'partial' | 'all';
      unlinkedVariantCount?: number;
    },
  ): ProductSummaryDto {
    // thumbnail은 product_images에서 가져온 값 사용
    const hideMembershipPriceForNonMembers =
      entity.version.hideMembershipPriceForNonMembers ?? entity.version.isMembershipOnly ?? false;

    return {
      versionId: entity.version.id,
      masterId: entity.id,
      name: entity.version.name,
      thumbnail: entity.thumbnail ?? null,
      brand: entity.version.brand,
      productCode: entity.version.productCode ?? null,
      supplyPrice: entity.version.supplyPrice ?? null,
      supplierId: entity.version.supplierId ?? null,
      hideMembershipPriceForNonMembers,
      isVisibleToMembersOnly: entity.version.isVisibleToMembersOnly ?? false,
      isOverseas: entity.version.isOverseas ?? false,
      isAddonOnly: entity.version.isAddonOnly ?? false,
      isMembershipOnly: hideMembershipPriceForNonMembers,
      status: entity.version.status,
      createdAt: DateMapper.toNotNullString(entity.createdAt),
      // master 에는 updatedAt 이 없다 — 목록의 '수정일시'는 노출 중인 버전의 수정 시각이다.
      updatedAt: DateMapper.toNotNullString(entity.version.updatedAt),
      optionGroupNames: entity.optionGroupNames,
      variantCount: entity.variantCount,
      variantPreviews: entity.variantPreviews ?? [],
      priceSummary: entity.priceSummary ?? null,
      soldOutState: entity.soldOutState ?? 'none',
      unlinkedVariantCount: entity.unlinkedVariantCount ?? 0,
    };
  }

  /**
   * Map entity to OptionGroupDto
   */
  static toOptionGroupDto(
    entity: ProductOptionGroupEntity & {
      displayName?: string;
      sortOrder?: number;
      isRequired?: boolean;
      values?: ProductOptionValueEntity[];
    },
  ): OptionGroupDto {
    return {
      id: entity.id,
      displayName: entity.displayName ?? '',
      sortOrder: entity.sortOrder ?? 0,
      isRequired: entity.isRequired ?? false,
      createdAt: DateMapper.toNotNullString(entity.createdAt),
      values: entity.values?.map((v) => this.toOptionValueDto(v)) ?? [],
    };
  }

  /**
   * Map entity to OptionValueDto
   */
  static toOptionValueDto(
    entity: ProductOptionValueEntity & { value?: string; displayName?: string; sortOrder?: number; isActive?: boolean },
  ): OptionValueDto {
    return {
      id: entity.id,
      value: entity.value ?? '',
      displayName: entity.displayName ?? '',
      sortOrder: entity.sortOrder ?? 0,
      isActive: entity.isActive ?? false,
      createdAt: DateMapper.toNotNullString(entity.createdAt),
    };
  }

  /**
   * Map entity to VariantDto
   */
  static toVariantDto(
    entity: ProductVariantEntity & {
      masterId?: string;
      optionValues?: Array<{ id: string; optionGroupId: string; createdAt: Date | null }>;
      price?: number;
    },
  ): VariantDto {
    return {
      id: entity.id,
      masterId: entity.masterId ?? '',
      variantName: entity.variantName,
      imageId: entity.imageId,
      displayOrder: entity.displayOrder,
      status: entity.status,
      isDefault: entity.isDefault,
      createdAt: DateMapper.toNotNullString(entity.createdAt),
      updatedAt: DateMapper.toNotNullString(entity.updatedAt),
      optionValues: entity.optionValues ?? [],
      price: entity.price,
    };
  }
}
