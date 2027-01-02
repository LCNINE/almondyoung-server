import type { ExtractResult } from './draft';

export type SuggestedInfoKey =
  | 'weight'
  | 'dimensions'
  | 'origin'
  | 'capacity'
  | 'composition'
  | 'expirationDate'
  | 'manufacturer'
  | 'material'
  | 'usage';

export type ProductInfoSuggestion = {
  brand?: string;
  productInfo: Partial<Record<SuggestedInfoKey, string>>;
};

const BLANK_VALUES = new Set(['-', '—', '–', '없음', '확인 필요', '확인필요', 'N/A', 'n/a']);
const CIRCLED_NUMBERS = '①②③④⑤⑥⑦⑧⑨⑩⑪⑫⑬⑭⑮⑯⑰⑱⑲⑳';

export function isBlankSpecValue(value: string | null | undefined): boolean {
  const trimmed = (value ?? '').trim();

  return trimmed.length === 0 || BLANK_VALUES.has(trimmed);
}

function cleaned(value: string | null | undefined): string | undefined {
  return isBlankSpecValue(value) ? undefined : (value ?? '').trim();
}

// 스토어프론트 상품정보 표가 ①②… 앞에서 줄을 바꾼다
function numberedSteps(steps: string[]): string | undefined {
  const lines = steps
    .map((step) => cleaned(step))
    .filter((step): step is string => Boolean(step))
    .slice(0, CIRCLED_NUMBERS.length)
    .map((step, index) => `${CIRCLED_NUMBERS[index]} ${step}`);

  return lines.length > 0 ? lines.join('\n') : undefined;
}

// 상품번호는 사내 관리 번호라 이미지에서 읽은 모델번호로 채우지 않는다
export function toProductInfoSuggestion(result: ExtractResult): ProductInfoSuggestion {
  const { facts } = result;
  const candidates: Record<SuggestedInfoKey, string | undefined> = {
    weight: cleaned(facts.weight),
    dimensions: cleaned(facts.dimensions),
    origin: cleaned(facts.origin),
    capacity: cleaned(facts.capacity),
    composition: cleaned(facts.composition),
    expirationDate: cleaned(facts.expiry),
    manufacturer: cleaned(facts.manufacturer),
    material: cleaned(facts.material),
    usage: numberedSteps(result.usageSteps.map(({ text }) => text)),
  };
  const productInfo = Object.fromEntries(
    Object.entries(candidates).filter((entry): entry is [SuggestedInfoKey, string] => Boolean(entry[1])),
  );
  const brand = cleaned(facts.brand);

  return { ...(brand ? { brand } : {}), productInfo };
}
