import { Injectable } from '@nestjs/common';
import { PRODUCT_SEARCH_SYNONYMS } from '../types/product-document.type';

/** 「손님이 하는 말 → 찾을 말」 한 줄. */
export type DictionaryEntry = { from: string; to: string[] };

// 대안마다 확실한 절이 하나씩 늘어난다. 묶음이 큰 말(롯드 6종)이 검색 한 번을 여섯 배로 만들지 않게 막는다.
export const MAX_ALTERNATIVES = 6;

const normalize = (value: string): string => value.replace(/\s+/g, '').toLowerCase();

/**
 * 검색어를 사전으로 푼다. 돌려주는 목록의 첫 번째는 항상 원래 검색어다.
 *
 * 맞추는 단위는 검색어 전체 또는 공백으로 나뉜 낱말 하나뿐이다. 낱말 속 부분일치로 두면
 * 「코스」가 「코스메틱」에 걸린다.
 */
export function expandWithEntries(q: string, entries: DictionaryEntry[]): string[] {
  const trimmed = q.trim();
  if (!trimmed) {
    return [];
  }

  const byKey = new Map<string, string[]>();
  for (const entry of entries) {
    const key = normalize(entry.from);
    byKey.set(key, [...(byKey.get(key) ?? []), ...entry.to]);
  }

  const alternatives = [trimmed];
  const push = (candidate: string): void => {
    if (alternatives.length < MAX_ALTERNATIVES && !alternatives.includes(candidate)) {
      alternatives.push(candidate);
    }
  };

  for (const replacement of byKey.get(normalize(trimmed)) ?? []) {
    push(replacement);
  }

  const words = trimmed.split(/\s+/);
  if (words.length > 1) {
    words.forEach((word, index) => {
      for (const replacement of byKey.get(normalize(word)) ?? []) {
        push([...words.slice(0, index), replacement, ...words.slice(index + 1)].join(' '));
      }
    });
  }

  return alternatives;
}

// "a,b,c" 한 줄을 a→[b,c], b→[a,c], c→[a,b] 로 편다.
function entriesFromSynonymGroups(groups: readonly string[]): DictionaryEntry[] {
  return groups.flatMap((line) => {
    const members = line
      .split(',')
      .map((member) => member.trim())
      .filter(Boolean);
    return members.map((from) => ({ from, to: members.filter((member) => member !== from) }));
  });
}

/**
 * 검색어를 사전으로 푸는 자리. 지금 출처는 코드의 동의어 묶음이고, 사전이 DB 로 옮겨 가면
 * 이 클래스의 출처만 바뀐다 — 부르는 쪽은 expand 만 안다.
 */
@Injectable()
export class SearchDictionaryService {
  private readonly entries = entriesFromSynonymGroups(PRODUCT_SEARCH_SYNONYMS);

  expand(q: string): string[] {
    return expandWithEntries(q, this.entries);
  }
}
