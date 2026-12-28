// src/lib/types/dto/matching.ts
// 상품 매칭 관련 DTO 타입 정의

import type {
  CompositionItemView,
  CompositionSource,
} from './line-composition';

export type MatchingStatus = 'pending' | 'matched' | 'ignored';
export type MatchingStrategy = 'void' | 'variant';
export type MatchingPriority = 'normal' | 'high';
export type LegacyIgnoredResolutionTarget = 'pending' | 'void';
export type AvailabilityOverride = 'manual_out_of_stock' | 'coming_soon' | null;
export type ProductSellableQuantityReason =
  | 'SELLABLE'
  | 'ALWAYS_SELLABLE_ZERO_STOCK'
  | 'PRE_STOCK_SELLABLE'
  | 'MANUAL_OUT_OF_STOCK'
  | 'COMING_SOON'
  | 'NOT_ACTIVE_VERSION'
  | 'VARIANT_INACTIVE'
  | 'SALES_NOT_STARTED'
  | 'SALES_ENDED'
  | 'MATCHING_MISSING'
  | 'MATCHING_PENDING'
  | 'MATCHING_IGNORED'
  | 'MATCHING_STRATEGY_UNSUPPORTED'
  | 'MATCHING_LINK_MISSING'
  | 'INSUFFICIENT_COMPONENT_STOCK';

export interface StockPolicyDto {
  preStockSellable: boolean;
  alwaysSellableZeroStock: boolean;
  availabilityOverride?: AvailabilityOverride;
  /** 표시 전용 출시예정일 (YYYY-MM-DD). 판매 개시는 입고가 연다 — ADR-0028. */
  comingSoonDate?: string | null;
  restockDate?: string | null;
  restockApproximate?: boolean;
  /** 표시 전용 단종 예정. 스토어프론트 옵션에 라벨만 붙는다. */
  discontinuing?: boolean;
}

export interface SkuMappingDto {
  skuId: string;
  quantity: number;
  skuName?: string;
  skuCode?: string;
}

/** core 의 CreateSkuDto 중 매칭 화면이 채우는 부분집합 */
export interface CreateSkuInputDto {
  name: string;
  stockType?: 'physical' | 'infinite' | 'drop_shipped' | 'consignment';
  holderId?: string;
  supplierIds?: string[];
  deliveryProfileId?: string;
  businessProductName?: string;
  importDeclarationNumber?: string;
  optionKey?: string;
  productDescription?: string;
  moq?: number;
  memo2?: string;
  memo3?: string;
}

/** 매칭 링크 한 항목. skuId 와 newSku 는 배타다. */
export interface MatchingLinkInputDto {
  skuId?: string;
  newSku?: CreateSkuInputDto;
  quantity?: number;
}

export interface OptionMappingDto {
  optionName: string;
  optionValue: string;
  skuId: string;
}

export interface ResolveMatchingDto {
  /** @deprecated links 를 쓴다 */
  skuIds?: string[];
  /** @deprecated links 를 쓴다 */
  skuMappings?: SkuMappingDto[];
  links?: MatchingLinkInputDto[];
  ignore?: boolean;
  resolveAsVoid?: boolean;
  strategy?: MatchingStrategy;
  stockPolicy?: StockPolicyDto;
  isGift: boolean;
}

export interface ResolveOptionMatchingDto {
  optionMappings: OptionMappingDto[];
}

export interface SetMatchingPriorityDto {
  priority: MatchingPriority;
}

export interface ChangeStrategyDto {
  strategy: MatchingStrategy;
}

export interface ResolveLegacyIgnoredMatchingDto {
  target: LegacyIgnoredResolutionTarget;
  stockPolicy?: StockPolicyDto;
}

export interface SelectedOptionDto {
  optionName: string;
  optionValue: string;
}

export interface VariantSkuLookupDto {
  selectedOptions?: SelectedOptionDto[];
}

export interface MatchingDto {
  id: string;
  variantId: string;
  status: MatchingStatus;
  priority: MatchingPriority;
  strategy?: MatchingStrategy;
  stockPolicy: StockPolicyDto;
  isGift: boolean;
  orderCount?: number;
  skuLinkCount?: number;
  hasSkuLinks?: boolean;
  createdAt: string;
  updatedAt: string;
  order?: {
    id: string;
    salesOrderId: string;
    salesChannel: string;
    channelOrderId: string;
    productName: string;
    optionName?: string;
    quantity: number;
    salesAmount: number;
    recipient: string;
    orderDate: string;
    shippingAddress?: string;
    customerName?: string;
    customerEmail?: string;
    customerPhone?: string;
  };
  matchedSkus?: SkuMappingDto[];
  links?: SkuMappingDto[];
  variant?: {
    id: string;
    name: string;
    masterId: string;
    optionKey?: Record<string, string>;
  };
  master?: {
    id: string;
    name: string;
  };
}

export interface MatchingsQuery {
  status?: MatchingStatus;
  limit?: number;
  offset?: number;
}

export interface MatchingsResponseDto {
  data: MatchingDto[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  hasNext: boolean;
  hasPrev: boolean;
}

export interface OrderLineMatchedSku {
  skuId: string;
  skuName: string;
  skuCode?: string;
  quantity: number;
}

export interface OrderLineDto {
  id: string;
  variantId: string;
  productName: string;
  quantity: number;
  unitPrice?: number;
  totalPrice?: number;
  salesOrderId: string;
  channelOrderId: string;
  displayOrderNo?: string | null;
  salesChannel: string;
  customerName?: string;
  customerPhone?: string;
  orderDate: string;
  channelProductId?: string;
  manualVendorId?: string;
  matchingId?: string;
  matchingStatus?: MatchingStatus;
  matchingStrategy?: MatchingStrategy;
  matchedSkus: OrderLineMatchedSku[];
  /** 라인 구성 출처. 없으면 아직 굳히지 않음(현재 상품매칭을 따른다) */
  compositionSource?: CompositionSource;
  /** 굳힌 라인의 구성. 옛 core 는 이 칸을 안 준다 */
  composition?: CompositionItemView[];
}

export interface OrderLinesResponseDto {
  data: OrderLineDto[];
  total: number;
  page: number;
  limit: number;
}

export interface OrderLinesQuery {
  matchingStatus?: MatchingStatus | 'unregistered';
  excludeMatched?: boolean;
  excludeShipped?: boolean;
  salesChannel?: string;
  startDate?: string;
  endDate?: string;
  keyword?: string;
  keywordType?: 'productName' | 'orderNumber' | 'customerName';
  variantId?: string;
  manualVendorId?: string;
  limit?: number;
  offset?: number;
}

export interface OrderLineGroupsQuery {
  excludeMatched?: boolean;
  excludeShipped?: boolean;
  salesChannel?: string;
  startDate?: string;
  endDate?: string;
  keyword?: string;
  keywordType?: 'productName' | 'orderNumber' | 'customerName';
  limit?: number;
  offset?: number;
}

export interface OrderLineGroupVendorDto {
  id: string;
  name: string;
  site: string;
}

export interface OrderLineGroupDto {
  salesChannel: string;
  manualVendor: OrderLineGroupVendorDto | null;
  variantId: string;
  channelProductId?: string;
  productName: string;
  lineCount: number;
  quantity: number;
  latestOrderDate: string;
  matchingId?: string;
  matchingStatus?: MatchingStatus;
  matchingStrategy?: MatchingStrategy;
  matchedSkus: OrderLineMatchedSku[];
}

export interface OrderLineGroupsResponseDto {
  data: OrderLineGroupDto[];
  total: number;
  totalLines: number;
  page: number;
  limit: number;
}

export interface VariantMatchingDto {
  id?: string;
  variantId: string;
  status: MatchingStatus;
  strategy?: MatchingStrategy;
  priority?: MatchingPriority;
  stockPolicy: StockPolicyDto;
  isGift: boolean;
  matchedSkus?: SkuMappingDto[];
  links?: SkuMappingDto[];
  createdAt: string;
  updatedAt: string;
}

export interface VariantSkuLookupResponseDto {
  skuId: string;
  quantity: number;
}

export interface ResolveMatchingResponseDto {
  id: string;
  status: MatchingStatus;
  message: string;
}

export interface SetMatchingPriorityResponseDto {
  id: string;
  priority: MatchingPriority;
}

export interface ChangeStrategyResponseDto {
  id: string;
  strategy: MatchingStrategy;
}

export interface UpdateStockPolicyResponseDto {
  id: string;
  stockPolicy: StockPolicyDto;
}

export interface ProductSellableQuantityProjectionComponentDto {
  skuId: string;
  requiredQuantity: number;
  availableQuantity: number;
  componentSellableQuantity: number;
}

export interface ProductSellableQuantityProjectionDto {
  variantId: string;
  masterId: string | null;
  versionId: string | null;
  matchingId: string | null;
  sellableQuantity: number;
  stockBoundQuantity: number;
  isSellable: boolean;
  reason: ProductSellableQuantityReason | string;
  preStockSellable: boolean;
  alwaysSellableZeroStock: boolean;
  availabilityOverride: AvailabilityOverride;
  comingSoonDate: string | null;
  inboundDate?: string | null;
  inboundApproximate?: boolean;
  inboundSource?: 'manual' | 'purchase_order' | 'inbound_shipment' | null;
  calculatedAt: string;
  components: ProductSellableQuantityProjectionComponentDto[];
}

export interface VariantMatchingBatchItemDto {
  variantId: string;
  exists: boolean;
  matching: VariantMatchingDto | null;
  hasPolicy?: boolean;
  stockPolicy: StockPolicyDto;
  projection: ProductSellableQuantityProjectionDto | null;
}

export interface CreatedStockDto {
  variantId: string;
  skuId: string;
  skuName: string;
  skuCode: string;
}

export interface VariantMatchingBatchResponseDto {
  data: VariantMatchingBatchItemDto[];
  createdStocks?: CreatedStockDto[];
}

export type UpdateVariantStockPolicyDto = Partial<StockPolicyDto>;

/** PUT /matchings/:variantId 요청 바디 */
export interface UpsertMatchingDto {
  masterId?: string | null;
  links?: MatchingLinkInputDto[];
  policy?: Partial<StockPolicyDto>;
}

export interface BulkUpsertMatchingItemDto {
  variantId: string;
  links: MatchingLinkInputDto[];
  policy: Partial<StockPolicyDto>;
  masterId?: string | null;
  expectedLinks?: HeldStockLinkDto[];
  expectedPolicy?: Partial<StockPolicyDto>;
  expectNotLive?: boolean;
}

export interface HeldStockLinkDto {
  skuId: string;
  quantity: number;
}

export interface HeldStockChangeDto {
  variantId: string;
  links?: HeldStockLinkDto[];
  policy?: Partial<StockPolicyDto>;
  expected: { links?: HeldStockLinkDto[]; policy?: Partial<StockPolicyDto> };
}

export interface NewStockItemDto {
  variantId: string;
  newSku: CreateSkuInputDto & { id: string };
}

export interface BulkUpsertMatchingDto {
  items: BulkUpsertMatchingItemDto[];
  newStocks?: NewStockItemDto[];
}

/** GET /matchings/masters/batch-stats 응답 단건 */
export interface MasterMatchingStatsDto {
  masterId: string;
  totalVariants: number;
  matchedVariants: number;
  pendingVariants: number;
  ignoredVariants: number;
  matchingRate: number;
}

export interface NameMatchPreviewDto {
  candidates: number;
  waitingOrderCandidates: number;
  sample: {
    matchingId: string;
    productName: string;
    optionName: string;
    skuId: string;
    skuName: string;
  }[];
}

export interface NameMatchApplyDto {
  resolved: number;
  skipped: number;
  failed: { matchingId: string; reason: string }[];
}
