export const PRODUCT_INFO_KEYS = [
  'productNumber',
  'weight',
  'dimensions',
  'origin',
  'capacity',
  'composition',
  'expirationDate',
  'manufacturer',
  'brand',
  'material',
  'usage',
] as const;

export type ProductInfoKey = (typeof PRODUCT_INFO_KEYS)[number];

export function toProductInfoRows(
  info: Readonly<Record<string, string | null | undefined>>,
): { key: ProductInfoKey; value: string }[] {
  return PRODUCT_INFO_KEYS.map((key) => ({ key, value: splitSteps(info[key] ?? '') }));
}

function splitSteps(value: string): string {
  return value.replace(/\r\n?/g, '\n').replace(/([^\s])[ \t]*([①-⑳])/g, '$1\n$2');
}
