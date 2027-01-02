// apps/channel-adapter/src/adapters/medusa/transformers/pim-to-medusa.transformer.ts
import { Logger } from '@nestjs/common';
import type { PimProductSnapshot, MedusaProductPayload } from '../../../types';

const logger = new Logger('PimToMedusaTransformer');
const DEFAULT_OPTION_TITLE = '기본 옵션';
const DEFAULT_OPTION_VALUE = '기본 옵션값';
const DEFAULT_SHIPPING_GROUP_CODE = 'default';

export interface MedusaSyncOverrides {
  categories?: Array<{ id: string }>;
  tags?: Array<{ value: string; id?: string }>;
  type_id?: string;
  shipping_profile_id?: string | null;
  sales_channels?: string[];
}

// PIM Product Snapshot을 Medusa Upsert Payload로 변환
export function transformPimToMedusa(
  snapshot: PimProductSnapshot,
  overrides?: MedusaSyncOverrides,
): MedusaProductPayload {
  logger.log(`Transforming PIM snapshot: ${snapshot.masterId} v${snapshot.version}`);
  // Core 이벤트 snapshot 의 thumbnail/image 는 "/files/{fileId}" 상대경로로 온다.
  // 스토어프론트는 `${fileBase}/files/public/{값}` 으로 이미지 URL 을 조합하므로,
  // Medusa 에는 fileId 만 저장해야 경로 중복(`/files/public//files/...` → 깨진 이미지)이
  // 생기지 않는다. 백필 상품도 thumbnail 에 fileId 만 저장돼 있어 형태가 일치한다.
  const toFileId = (value?: string | null): string | undefined => {
    if (!value) return undefined;
    if (/^https?:\/\//i.test(value)) return value; // 이미 절대 URL 이면 보존
    return value.replace(/^\/+/, '').replace(/^files\//, '');
  };

  // 1. 기본 정보
  const title = snapshot.name || '제목 없음';
  const handle = `${snapshot.masterId}`;
  const status = mapPimStatusToMedusaStatus(snapshot.status);

  const description = undefined;

  // 2. 이미지
  // PIM의 sortOrder에 따라 정렬 - 배열 순서가 Medusa의 rank가 됨
  const images =
    snapshot.images
      ?.slice() // 원본 배열 복사
      .sort((a, b) => {
        // isPrimary가 true인 것을 먼저
        if (a.isPrimary && !b.isPrimary) return -1;
        if (!a.isPrimary && b.isPrimary) return 1;
        // 그 다음 sortOrder로 정렬
        return a.sortOrder - b.sortOrder;
      })
      .map((img) => ({
        url: toFileId(img.fileId ?? img.url) ?? img.url,
      })) || [];

  // 3. 활성 variants만 먼저 필터링 (deleted/가격없는 variant 제외)
  const SKIP_VARIANTS_WITHOUT_PRICE = process.env.SKIP_VARIANTS_WITHOUT_PRICE === 'true';
  const activeVariants = (snapshot.variants || [])
    .filter((v) => v.status !== 'deleted')
    .filter((v) => !SKIP_VARIANTS_WITHOUT_PRICE || (v.basePrice !== undefined && v.basePrice !== null));

  // 4. 옵션 스키마/제목 목록 산출 (활성 variants 기준)
  const { options, optionTitles, defaultOptionTitles, isOptionlessProduct, valueRanks } = buildOptionSchema(
    snapshot.optionGroups || [],
    activeVariants,
  );

  // 5. Variants 변환 (이미 필터링된 activeVariants 사용)
  const variants = transformVariants(
    activeVariants,
    optionTitles,
    defaultOptionTitles,
    isOptionlessProduct,
    valueRanks,
  );

  const fulfillmentKind = snapshot.fulfillmentKind ?? 'physical';
  const requiresShipping = fulfillmentKind === 'physical';
  const shippingGroupCode = snapshot.shippingGroupCode?.trim() || DEFAULT_SHIPPING_GROUP_CODE;

  // 6. 메타데이터
  const hideMembershipPriceForNonMembers =
    snapshot.hideMembershipPriceForNonMembers ?? snapshot.isMembershipOnly ?? false;
  const metadata = {
    pimMasterId: snapshot.masterId,
    pimVersionId: snapshot.versionId,
    pimVersion: snapshot.version,
    brand: snapshot.brand,
    // 스토어프론트 «상품정보» 표는 product.metadata 를 그대로 읽는다 (키 이름이 곧 표의 행).
    ...(snapshot.productInfo ?? {}),
    seoTitle: snapshot.seoTitle,
    seoDescription: snapshot.seoDescription,
    seoKeywords: snapshot.seoKeywords,
    isWholesaleOnly: snapshot.isWholesaleOnly,
    // 멤버십가 공개 제한 플래그 — Medusa/스토어프론트에서 상품 숨김 용도로 쓰지 않는다.
    // 비회원에게 멤버십가 숫자 대신 "멤버십 회원 공개"를 표시하기 위한 표시 정책 값이다.
    hideMembershipPriceForNonMembers,
    isMembershipOnly: hideMembershipPriceForNonMembers,
    isVisibleToMembersOnly: snapshot.isVisibleToMembersOnly ?? false,
    isOverseas: snapshot.isOverseas ?? false,
    productType: snapshot.productType,
    pimPurchaseConstraint: snapshot.purchaseConstraint ?? null,
    // 수량 할인 기간. 화면이 가격표 기간과 같은 창으로 구간표를 거른다.
    quantityDiscount: snapshot.quantityDiscount ?? null,
    addons: [...(snapshot.addons ?? [])].sort((a, b) => a.sortOrder - b.sortOrder),
    isAddonOnly: snapshot.isAddonOnly ?? false,
    fulfillmentKind,
    requiresShipping,
    shippingGroupCode,
    // Medusa merges metadata; only an explicit empty string removes a revoked model.
    model3dFileId: snapshot.model3dFileId ?? '',
    optionValueImages: buildOptionValueImages(snapshot.optionGroups),
    syncedAt: new Date().toISOString(),
  };

  // 7. 분류
  const categories = overrides?.categories ?? snapshot.categoryIds?.map((id) => ({ id }));
  const tags = overrides?.tags ?? snapshot.tags?.map((value) => ({ value }));
  const salesChannels = overrides?.sales_channels?.map((id) => ({ id }));

  return {
    title,
    handle,
    status,
    description,
    thumbnail: toFileId(snapshot.thumbnail),
    images,
    options,
    variants,
    categories,
    tags,
    shipping_profile_id: requiresShipping ? (overrides?.shipping_profile_id ?? undefined) : null,
    sales_channels: salesChannels,
    metadata,
    is_giftcard: snapshot.isGiftcard,
    discountable: snapshot.discountable,
  };
}

// PIM 상태를 Medusa 상태로 매핑
function mapPimStatusToMedusaStatus(pimStatus: string): 'draft' | 'published' | 'proposed' | 'rejected' {
  switch (pimStatus) {
    case 'active':
      return 'published';
    case 'draft':
      return 'draft';
    case 'inactive':
      return 'draft';
    default:
      logger.warn(`Unknown PIM status: ${pimStatus}, defaulting to 'draft'`);
      return 'draft';
  }
}

// PIM 옵션 그룹을 Medusa 옵션으로 변환
function transformOptions(
  optionGroups: PimProductSnapshot['optionGroups'],
): Array<{ title: string; values: string[] }> {
  if (!optionGroups || optionGroups.length === 0) {
    // Medusa requires at least one option
    return [{ title: DEFAULT_OPTION_TITLE, values: [DEFAULT_OPTION_VALUE] }];
  }

  return optionGroups.map((group) => ({
    title: group.name,
    values: group.values.map((v) => v.name),
  }));
}

// 옵션 제목 → (옵션값 이름 → 사진 파일 id). 사진이 하나도 없으면 빈 문자열이라야 Medusa 가 지난 값을 지운다.
function buildOptionValueImages(
  optionGroups: PimProductSnapshot['optionGroups'],
): Record<string, Record<string, string>> | '' {
  const images: Record<string, Record<string, string>> = {};
  for (const group of optionGroups ?? []) {
    for (const value of group.values) {
      if (!value.imageUrl) continue;

      images[group.name] = { ...images[group.name], [value.name]: value.imageUrl };
    }
  }

  return Object.keys(images).length > 0 ? images : '';
}

// 옵션 제목 → (옵션값 → PIM 이 보낸 순서). 스냅샷에 없는 값은 순위가 없다.
type OptionValueRanks = Map<string, Map<string, number>>;

const rankOf = (ranks: OptionValueRanks, title: string, value: string): number =>
  ranks.get(title)?.get(value) ?? Number.MAX_SAFE_INTEGER;

// 옵션 스키마 구성: 옵션 제목 목록 + 각 옵션의 값 목록. Variants에 사용된 값도 포함시키며, 부족할 경우 기본 옵션값을 포함시켜 변환 시 옵션 개수 불일치 오류를 방지.
function buildOptionSchema(
  optionGroups: PimProductSnapshot['optionGroups'],
  variants: PimProductSnapshot['variants'],
): {
  options: Array<{ title: string; values: string[] }>;
  optionTitles: string[];
  defaultOptionTitles: string[];
  isOptionlessProduct: boolean;
  valueRanks: OptionValueRanks;
} {
  const optionSets = new Map<string, Set<string>>();

  // PIM 이 보낸 배열 순서가 어드민에서 정한 sortOrder 다. Medusa 는 옵션값 순서를 저장할 자리가
  // 없어(product_option_value 에 rank 컬럼이 없다) 사전순으로 돌려주므로, 이 순위를 variant
  // metadata 로 실어 보내 스토어프론트가 복원한다.
  const valueRanks: OptionValueRanks = new Map();
  optionGroups?.forEach((group) => {
    const ranks = new Map<string, number>();
    group.values.forEach((value, index) => ranks.set(value.name, index));
    valueRanks.set(group.name, ranks);
  });

  // 1) PIM 옵션 그룹에서 옵션 제목(name)만 초기화 (값은 variant 기준으로 수집)
  if (optionGroups && optionGroups.length > 0) {
    optionGroups.forEach((group) => {
      if (!optionSets.has(group.name)) {
        optionSets.set(group.name, new Set<string>());
      }
    });
  }

  // 2) 활성 Variants의 optionCombination에서 실제 사용 중인 값만 수집
  if (variants) {
    variants.forEach((variant) => {
      variant.optionCombination?.forEach((opt) => {
        const set = optionSets.get(opt.name) || new Set<string>();
        set.add(opt.value);
        optionSets.set(opt.name, set);
      });
    });
  }

  // 2-1) 옵션 제목은 있지만 값이 비어있는 그룹 제거 (활성 variant가 사용하지 않는 옵션)
  for (const [title, values] of optionSets) {
    if (values.size === 0) {
      optionSets.delete(title);
    }
  }

  // 3) 어떤 옵션도 없으면 기본 옵션 1개/값 1개 구성
  if (optionSets.size === 0) {
    return {
      options: [
        {
          title: DEFAULT_OPTION_TITLE,
          values: [DEFAULT_OPTION_VALUE],
        },
      ],
      optionTitles: [DEFAULT_OPTION_TITLE],
      defaultOptionTitles: [DEFAULT_OPTION_TITLE],
      isOptionlessProduct: true,
      valueRanks,
    };
  }

  const optionTitles = Array.from(optionSets.keys());

  // 4) 일부 variant가 값을 갖지 않는 옵션 타이틀에만 기본 옵션값 추가
  const defaultOptionTitles = new Set<string>();
  if (variants && variants.length > 0) {
    optionTitles.forEach((title) => {
      const hasMissing = variants.some((variant) => {
        const hasValue = variant.optionCombination?.some((opt) => opt.name === title && opt.value);
        return !hasValue;
      });
      if (hasMissing) {
        defaultOptionTitles.add(title);
        optionSets.get(title)?.add(DEFAULT_OPTION_VALUE);
      }
    });
  }

  const options = optionTitles.map((title) => ({
    title,
    values: Array.from(optionSets.get(title) || []).sort((a, b) => {
      const rankA = rankOf(valueRanks, title, a);
      const rankB = rankOf(valueRanks, title, b);
      return rankA !== rankB ? rankA - rankB : a.localeCompare(b);
    }),
  }));

  return {
    options,
    optionTitles,
    defaultOptionTitles: Array.from(defaultOptionTitles),
    isOptionlessProduct: false,
    valueRanks,
  };
}

// PIM Variants를 Medusa Variants로 변환
function transformVariants(
  pimVariants: PimProductSnapshot['variants'],
  optionTitles: string[],
  defaultOptionTitles: string[],
  isOptionlessProduct: boolean,
  valueRanks: OptionValueRanks,
): MedusaProductPayload['variants'] {
  const defaultableTitles = new Set(defaultOptionTitles || []);

  if (!pimVariants || pimVariants.length === 0) {
    logger.warn('No variants found in PIM snapshot');
    return [];
  }

  // 이미 호출부에서 deleted/가격 필터링 완료된 상태
  const mapped = pimVariants.map((variant) => {
    // 옵션 조합 매핑 (부족한 옵션은 기본 옵션값으로 채워서 Medusa 옵션 개수 불일치 오류 방지)
    const rawOptions =
      variant.optionCombination?.reduce(
        (acc, opt) => {
          acc[opt.name] = opt.value;
          return acc;
        },
        {} as Record<string, string>,
      ) || {};
    const options: Record<string, string> = {};
    if (optionTitles.length > 0) {
      optionTitles.forEach((title) => {
        if (rawOptions[title]) {
          options[title] = rawOptions[title];
        } else if (defaultableTitles.has(title)) {
          options[title] = DEFAULT_OPTION_VALUE;
        }
      });
    }

    const optionRanks: Record<string, number> = {};
    for (const [title, value] of Object.entries(options)) {
      const rank = valueRanks.get(title)?.get(value);
      if (rank !== undefined) optionRanks[title] = rank;
    }

    const hasOptions = optionTitles.length > 0;
    const visibleOptionValues = Object.values(options).filter(
      (value) => value && value !== 'Default' && value !== DEFAULT_OPTION_VALUE,
    );
    const isSingleVariantNoOptions = isOptionlessProduct && pimVariants.length === 1;

    // Variant 제목: 옵션 없는 단일 품목이면 "기본 품목", 그 외엔 옵션 조합/이름 우선
    const title = isSingleVariantNoOptions
      ? '기본 품목'
      : variant.variantName ||
        (visibleOptionValues.length > 0 ? visibleOptionValues.join(' / ') : `Variant ${variant.id.slice(0, 8)}`);

    // 가격 배열 구성 (기본 가격만 포함)
    const prices: Array<{
      amount: number;
      currency_code: string;
    }> = [];

    // 1. 일반 가격 (basePrice)
    if (variant.basePrice !== undefined && variant.basePrice !== null) {
      prices.push({
        amount: Math.round(variant.basePrice),
        currency_code: 'krw',
      });
    }

    const stripBarcode = process.env.STRIP_BARCODE_ON_SYNC === 'true';

    return {
      title,
      sku: variant.sku || undefined,
      barcode: stripBarcode ? undefined : variant.variantCode || undefined,
      manage_inventory: false,

      weight: variant.weight,
      length: variant.length,
      width: variant.width,
      height: variant.height,
      origin_country: variant.originCountry,
      mid_code: variant.midCode,
      hs_code: variant.hsCode,
      material: variant.material,

      options: Object.keys(options).length > 0 ? options : undefined,
      prices: prices.length > 0 ? prices : undefined,
      metadata: {
        pimVariantId: variant.id,
        variantCode: variant.variantCode,
        displayOrder: variant.displayOrder,
        // 스토어프론트가 옵션 나열 순서를 복원하는 근거. Medusa 는 옵션값 순서를 보존하지 않는다.
        pimOptionRanks: optionRanks,
        // Price List 동기화를 위해 원본 가격 정보 보존
        membershipPrice: variant.membershipPrice,
        tieredPrices: variant.tieredPrices,
        membershipTieredPrices: variant.membershipTieredPrices ?? [],
      },
    };
  });

  // Medusa는 한 product 안에서 옵션 조합이 모두 고유해야 한다. 옵션 매핑이 누락된
  // PIM variant 들이 buildOptionSchema 의 DEFAULT 채움으로 같은 조합으로 수렴하면
  // Medusa update가 거부된다. 첫 출현만 살리고 나머지는 경고와 함께 버린다.
  const seen = new Map<string, NonNullable<MedusaProductPayload['variants']>[number]>();
  for (const v of mapped) {
    const key = JSON.stringify(Object.entries(v.options ?? {}).sort());
    const existing = seen.get(key);
    if (existing) {
      logger.warn(
        `Dropping variant ${v.sku ?? v.title} due to duplicate option combo (kept ${existing.sku ?? existing.title}). PIM 옵션 매핑 누락 가능성.`,
      );
      continue;
    }
    seen.set(key, v);
  }
  return Array.from(seen.values());
}

// validatePimSnapshot 이 던지는 에러. error-classifier 가 name 으로 식별해
// 즉시 실패(skip) 처리하도록 한다 — data 자체가 잘못된 거라 재시도해도 같음.
export class PimSnapshotValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ValidationError';
  }
}

// 최소 검증: 필수 필드 체크
export function validatePimSnapshot(snapshot: PimProductSnapshot): void {
  if (!snapshot.masterId) {
    throw new PimSnapshotValidationError('PIM snapshot missing masterId');
  }
  if (!snapshot.versionId) {
    throw new PimSnapshotValidationError('PIM snapshot missing versionId');
  }
  if (!snapshot.name) {
    throw new PimSnapshotValidationError('PIM snapshot missing name');
  }
  if (!snapshot.variants || snapshot.variants.length === 0) {
    throw new PimSnapshotValidationError('PIM snapshot must have at least one variant');
  }

  // 가격 검증: 최소 하나의 variant에 가격이 있어야 함
  const SKIP_VARIANTS_WITHOUT_PRICE = process.env.SKIP_VARIANTS_WITHOUT_PRICE === 'true';
  if (SKIP_VARIANTS_WITHOUT_PRICE) {
    const validVariants = snapshot.variants.filter(
      (v) => v.status !== 'deleted' && v.basePrice !== undefined && v.basePrice !== null,
    );
    if (validVariants.length === 0) {
      throw new PimSnapshotValidationError('PIM snapshot has no variants with valid prices');
    }
  }
}
