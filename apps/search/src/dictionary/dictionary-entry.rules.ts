import { BadRequestError } from '@app/shared';
import type { SearchDictionaryEntry } from '../db/schema';

/** 「손님이 하는 말 → 찾을 말」 한 줄. */
export type DictionaryEntry = { from: string; to: string[] };

// 대안마다 확실한 절이 하나씩 늘어난다. 묶음이 큰 말(롯드 6종)이 검색 한 번을 여섯 배로 만들지 않게 막는다.
export const MAX_ALTERNATIVES = 6;

// 한 글자 낱말(젤·펜)은 상품 절반에 걸려 검색을 흐린다.
export const MIN_TERM_LENGTH = 2;
export const MAX_TERM_LENGTH = 50;

export const normalizeTerm = (value: string): string => value.replace(/\s+/g, '').toLowerCase();

export type DictionaryEntryInput = {
  kind: 'one_way' | 'group';
  sourceTerm?: string | null;
  terms: string[];
};

export type CleanDictionaryEntry = {
  kind: 'one_way' | 'group';
  sourceTerm: string | null;
  sourceNorm: string | null;
  terms: string[];
};

function assertLength(term: string): void {
  if (/[,\r\n]/.test(term)) {
    throw new BadRequestError(`낱말에는 쉼표와 줄바꿈을 쓸 수 없습니다: ${term}`);
  }
  // 정규화 길이만 보면 공백을 길게 늘인 낱말이 통과한다. 관리 화면 폼과 같은 기준.
  if (term.trim().length > MAX_TERM_LENGTH) {
    throw new BadRequestError(`낱말은 공백을 포함해 ${MAX_TERM_LENGTH}자까지입니다: ${term}`);
  }
  const length = normalizeTerm(term).length;
  if (length < MIN_TERM_LENGTH || length > MAX_TERM_LENGTH) {
    throw new BadRequestError(`낱말은 공백을 빼고 ${MIN_TERM_LENGTH}~${MAX_TERM_LENGTH}자여야 합니다: ${term}`);
  }
}

// 정규화해서 같은 낱말은 먼저 나온 것만 남긴다.
function uniqueTerms(terms: string[]): string[] {
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const raw of terms) {
    const term = raw.trim();
    const norm = normalizeTerm(term);
    if (!norm || seen.has(norm)) {
      continue;
    }
    seen.add(norm);
    kept.push(term);
  }
  return kept;
}

export function cleanEntryInput(input: DictionaryEntryInput): CleanDictionaryEntry {
  const terms = uniqueTerms(input.terms);
  terms.forEach(assertLength);

  if (input.kind === 'group') {
    if (terms.length < 2) {
      throw new BadRequestError('묶음에는 서로 다른 낱말이 둘 이상 있어야 합니다.');
    }
    if (terms.length > MAX_ALTERNATIVES) {
      throw new BadRequestError(`묶음은 낱말 ${MAX_ALTERNATIVES}개까지 둘 수 있습니다.`);
    }
    return { kind: 'group', sourceTerm: null, sourceNorm: null, terms };
  }

  const sourceTerm = (input.sourceTerm ?? '').trim();
  if (!sourceTerm) {
    throw new BadRequestError('손님이 하는 말을 적어 주세요.');
  }
  assertLength(sourceTerm);
  const sourceNorm = normalizeTerm(sourceTerm);

  if (terms.length === 0) {
    throw new BadRequestError('찾을 말을 하나 이상 적어 주세요.');
  }
  // 원래 검색어가 대안 목록의 첫 자리를 차지한다.
  if (terms.length > MAX_ALTERNATIVES - 1) {
    throw new BadRequestError(`찾을 말은 ${MAX_ALTERNATIVES - 1}개까지 둘 수 있습니다.`);
  }
  if (terms.some((term) => normalizeTerm(term) === sourceNorm)) {
    throw new BadRequestError('손님이 하는 말을 자기 자신으로 풀 수 없습니다.');
  }
  return { kind: 'one_way', sourceTerm, sourceNorm, terms };
}

/** 같은 묶음인지 견주는 값 — 순서·공백·대소문자를 지운다. */
export function groupKey(terms: string[]): string {
  return terms.map(normalizeTerm).sort().join('\u0000');
}

/** 한 낱말은 항목 하나에만 «키» 로 있을 수 있다. 키 = 한쪽 방향의 손님 말, 묶음의 모든 낱말(정규화). */
export function entryKeys(entry: Pick<CleanDictionaryEntry, 'kind' | 'sourceNorm' | 'terms'>): string[] {
  if (entry.kind === 'group') {
    return entry.terms.map(normalizeTerm);
  }
  return entry.sourceNorm ? [entry.sourceNorm] : [];
}

type KeyedRow = Pick<SearchDictionaryEntry, 'id' | 'kind' | 'sourceNorm' | 'terms'>;

/** 새 항목의 키 중 다른 행의 키와 겹치는 첫 번째. 없으면 undefined. */
export function findKeyClash<R extends KeyedRow>(
  entry: Pick<CleanDictionaryEntry, 'kind' | 'sourceNorm' | 'terms'>,
  rows: R[],
  exceptId?: string,
): { key: string; row: R } | undefined {
  const others = rows.filter((row) => row.id !== exceptId);
  for (const key of entryKeys(entry)) {
    const row = others.find((other) => entryKeys(other).includes(key));
    if (row) {
      return { key, row };
    }
  }
  return undefined;
}

/** 저장된 행을 검색이 쓰는 「손님 말 → 찾을 말」 줄로 편다. 묶음은 낱말마다 나머지로 푼다. */
export function toDictionaryEntries(
  rows: Array<Pick<SearchDictionaryEntry, 'kind' | 'sourceTerm' | 'terms'>>,
): DictionaryEntry[] {
  return rows.flatMap((row): DictionaryEntry[] => {
    if (row.kind === 'group') {
      return row.terms.map((from) => ({ from, to: row.terms.filter((term) => term !== from) }));
    }
    return row.sourceTerm ? [{ from: row.sourceTerm, to: row.terms }] : [];
  });
}
