import type { ProductInfoSuggestion } from '@packages/product-description';
import {
  PRODUCT_INFO_FIELDS,
  type ProductInfoValues,
  toProductInfoDto,
} from '../general/basic-information-model';

export type ProductInfoDraft = {
  brand: string;
  productInfo: ProductInfoValues;
};

export type ProductInfoDraftKey = 'brand' | keyof ProductInfoValues;

function isEmpty(value: string | undefined): boolean {
  return (value ?? '').trim().length === 0;
}

export function toProductInfoDraft(
  brand: string | null | undefined,
  productInfo: ProductInfoValues | null | undefined
): ProductInfoDraft {
  return { brand: brand ?? '', productInfo: { ...(productInfo ?? {}) } };
}

export function fillEmptyProductInfo(
  current: ProductInfoDraft,
  suggestion: ProductInfoSuggestion
): { next: ProductInfoDraft; filled: ProductInfoDraftKey[] } {
  const filled: ProductInfoDraftKey[] = [];
  const productInfo: ProductInfoValues = { ...current.productInfo };
  let brand = current.brand;

  if (suggestion.brand && isEmpty(brand)) {
    brand = suggestion.brand;
    filled.push('brand');
  }

  for (const [key, value] of Object.entries(suggestion.productInfo) as [
    keyof ProductInfoValues,
    string,
  ][]) {
    if (!value || !isEmpty(productInfo[key])) continue;

    productInfo[key] = value;
    filled.push(key);
  }

  if (filled.length === 0) return { next: current, filled };

  return { next: { brand, productInfo }, filled };
}

export function toProductInfoSaveDto(draft: ProductInfoDraft): {
  brand: string | null;
  productInfo: ProductInfoValues | null;
} {
  const brand = draft.brand.trim();

  return {
    brand: brand.length > 0 ? brand : null,
    productInfo: toProductInfoDto(draft.productInfo),
  };
}

export function toTypedInfoText(
  before: ProductInfoDraft,
  after: ProductInfoDraft
): string {
  const old = toProductInfoSaveDto(before);
  const typed = toProductInfoSaveDto(after);
  const fields = [
    { label: '브랜드', value: typed.brand, was: old.brand },
    ...PRODUCT_INFO_FIELDS.map(({ key, label }) => ({
      label,
      value: typed.productInfo?.[key],
      was: old.productInfo?.[key],
    })),
  ];

  return fields
    .filter(({ value, was }) => value && value !== was)
    .map(({ label, value }) => `${label}: ${value}`)
    .join('\n');
}
