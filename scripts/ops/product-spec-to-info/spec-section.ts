import { type SuggestedInfoKey, isBlankSpecValue } from '../../../packages/product-description';

export type SpecExtraction =
  | { kind: 'none' }
  | { kind: 'skip'; reason: string }
  | {
      kind: 'ok';
      brand?: string;
      productInfo: Partial<Record<SuggestedInfoKey, string>>;
      stripped: string;
    };

const LABELS: Record<string, 'brand' | SuggestedInfoKey> = {
  브랜드: 'brand',
  '용량/사이즈': 'capacity',
  용량: 'capacity',
  사이즈: 'capacity',
  원산지: 'origin',
  구성: 'composition',
  유통기한: 'expirationDate',
  유효일자: 'expirationDate',
  제조사: 'manufacturer',
  소재: 'material',
  무게: 'weight',
  '상품 무게': 'weight',
  규격: 'dimensions',
  '상품 규격': 'dimensions',
};

const SPEC_HEADING = /^##\s*상세\s*스펙\s*$/;
const NEXT_SECTION = /^#{1,2}\s/;
const HASHTAG_LINE = /^#[^\s#]\S*(\s+#[^\s#]\S*)*\s*$/;
const DIRECTIVE_LINE = /^:{1,3}[a-zA-Z]/;
const SEPARATOR_ROW = /^\|[\s:|-]+\|$/;

function cells(row: string): string[] {
  return row
    .slice(1, -1)
    .split('|')
    .map((cell) => cell.trim());
}

export function extractSpecSection(markdown: string): SpecExtraction {
  const lines = markdown.split('\n');
  const start = lines.findIndex((line) => SPEC_HEADING.test(line.trim()));

  if (start === -1) return { kind: 'none' };

  let end = start + 1;
  while (end < lines.length) {
    const line = lines[end].trim();

    if (NEXT_SECTION.test(line) || HASHTAG_LINE.test(line)) break;

    end++;
  }

  const kept: string[] = [];
  const productInfo: Partial<Record<SuggestedInfoKey, string>> = {};
  let brand: string | undefined;

  for (const raw of lines.slice(start + 1, end)) {
    const line = raw.trim();

    if (line.length === 0 || SEPARATOR_ROW.test(line)) continue;

    if (DIRECTIVE_LINE.test(line)) {
      kept.push(raw);
      continue;
    }

    if (!line.startsWith('|') || !line.endsWith('|')) {
      return { kind: 'skip', reason: '스펙 섹션에 표 밖의 글이 있다' };
    }

    const [label, value = ''] = cells(line);

    if (label === '항목') continue;

    const key = LABELS[label];

    if (!key) return { kind: 'skip', reason: `상품정보에 없는 항목: ${label}` };

    if (isBlankSpecValue(value)) continue;

    if (key === 'brand') brand = value;
    else productInfo[key] = value;
  }

  const stripped = [...lines.slice(0, start), ...kept, '', ...lines.slice(end)]
    .join('\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return { kind: 'ok', ...(brand ? { brand } : {}), productInfo, stripped };
}
