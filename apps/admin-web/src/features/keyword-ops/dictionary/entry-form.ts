import type { DictionaryEntry, DictionaryEntryInput, DictionaryEntryKind } from '@/lib/api/domains/search';

// 아래 숫자는 서버 규칙(apps/search/src/dictionary/dictionary-entry.rules.ts)과 같아야 한다.
const MIN_TERM_LENGTH = 2;
const MAX_TERM_LENGTH = 50;
const MAX_ONE_WAY_TERMS = 5;
const MIN_GROUP_TERMS = 2;
const MAX_GROUP_TERMS = 6;

export type EntryFormValue = {
  kind: DictionaryEntryKind;
  sourceTerm: string;
  termsText: string;
  memo: string;
};

const normalize = (value: string): string => value.replace(/\s+/g, '').toLowerCase();

export function emptyEntryForm(prefill?: { sourceTerm?: string; term?: string }): EntryFormValue {
  return { kind: 'one_way', sourceTerm: prefill?.sourceTerm ?? '', termsText: prefill?.term ?? '', memo: '' };
}

export function formFromEntry(entry: DictionaryEntry): EntryFormValue {
  return {
    kind: entry.kind,
    sourceTerm: entry.sourceTerm ?? '',
    termsText: entry.terms.join(', '),
    memo: entry.memo ?? '',
  };
}

export function parseTerms(termsText: string): string[] {
  return termsText
    .split(/[,\n]/)
    .map((term) => term.trim())
    .filter((term) => term.length > 0);
}

// 서버가 정규화한 모양이 같은 낱말을 하나로 보므로 같은 눈으로 센다.
function distinctTerms(terms: string[]): string[] {
  const seen = new Set<string>();
  return terms.filter((term) => {
    const norm = normalize(term);
    if (!norm || seen.has(norm)) return false;
    seen.add(norm);
    return true;
  });
}

export function toEntryInput(form: EntryFormValue): DictionaryEntryInput {
  const terms = parseTerms(form.termsText);
  const memo = form.memo.trim() || null;
  if (form.kind === 'group') {
    return { kind: 'group', terms, memo };
  }
  return { kind: 'one_way', sourceTerm: form.sourceTerm.trim(), terms, memo };
}

function lengthError(term: string): string | null {
  const length = normalize(term).length;
  if (length < MIN_TERM_LENGTH || length > MAX_TERM_LENGTH) {
    return `낱말은 공백을 빼고 ${MIN_TERM_LENGTH}~${MAX_TERM_LENGTH}자여야 합니다: ${term}`;
  }
  return null;
}

export function entryFormError(form: EntryFormValue): string | null {
  const terms = distinctTerms(parseTerms(form.termsText));
  const termError = terms.map(lengthError).find((message) => message !== null);
  if (termError) return termError;

  if (form.kind === 'group') {
    if (terms.length < MIN_GROUP_TERMS) return '서로 다른 낱말을 둘 이상 적어 주세요.';
    if (terms.length > MAX_GROUP_TERMS) return `묶음은 낱말 ${MAX_GROUP_TERMS}개까지 둘 수 있습니다.`;
    return null;
  }

  const sourceTerm = form.sourceTerm.trim();
  if (!sourceTerm) return '손님이 하는 말을 적어 주세요.';
  const sourceError = lengthError(sourceTerm);
  if (sourceError) return sourceError;
  if (terms.length === 0) return '찾을 말을 하나 이상 적어 주세요.';
  if (terms.length > MAX_ONE_WAY_TERMS) return `찾을 말은 ${MAX_ONE_WAY_TERMS}개까지 둘 수 있습니다.`;
  if (terms.some((term) => normalize(term) === normalize(sourceTerm))) {
    return '손님이 하는 말을 자기 자신으로 풀 수 없습니다.';
  }
  return null;
}

export function previewTermsOf(form: EntryFormValue): string[] {
  if (entryFormError(form) !== null) return [];
  const terms = parseTerms(form.termsText);
  return form.kind === 'group' ? terms : [form.sourceTerm.trim(), ...terms];
}
