import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import {
  DictionaryEntry,
  MAX_ALTERNATIVES,
  normalizeTerm,
  toDictionaryEntries,
} from '../dictionary/dictionary-entry.rules';
import { SearchDictionaryRepository } from '../dictionary/search-dictionary.repository';

export type { DictionaryEntry };
export { MAX_ALTERNATIVES };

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
    const key = normalizeTerm(entry.from);
    byKey.set(key, [...(byKey.get(key) ?? []), ...entry.to]);
  }

  const alternatives = [trimmed];
  const push = (candidate: string): void => {
    if (alternatives.length < MAX_ALTERNATIVES && !alternatives.includes(candidate)) {
      alternatives.push(candidate);
    }
  };

  for (const replacement of byKey.get(normalizeTerm(trimmed)) ?? []) {
    push(replacement);
  }

  const words = trimmed.split(/\s+/);
  if (words.length > 1) {
    words.forEach((word, index) => {
      for (const replacement of byKey.get(normalizeTerm(word)) ?? []) {
        push([...words.slice(0, index), replacement, ...words.slice(index + 1)].join(' '));
      }
    });
  }

  return alternatives;
}

/** 사전을 다시 읽는 간격. 성공·실패 모두 마지막 시도부터 센다. */
const REFRESH_INTERVAL_MS = 60_000;

/**
 * 검색어를 사전으로 푸는 자리. 사전은 DB 에서 읽어 메모리에 들고, 검색 요청은 메모리만 본다.
 * DB 를 못 읽으면 마지막으로 읽은 사전으로 간다.
 */
@Injectable()
export class SearchDictionaryService implements OnModuleInit {
  private readonly logger = new Logger(SearchDictionaryService.name);
  private entries: DictionaryEntry[] = [];
  private lastAttemptAt = 0;
  private loading: Promise<void> | null = null;

  constructor(private readonly repository: SearchDictionaryRepository) {}

  onModuleInit(): void {
    // 부팅이 DB 를 기다리지 않는다. 읽기 전 검색은 원래 검색어만 쓴다.
    void this.load();
  }

  /** 읽어서 통째로 갈아 끼운다. 던지지 않는다. 읽는 중이면 그 읽기를 돌려준다. */
  load(): Promise<void> {
    if (this.loading) {
      return this.loading;
    }
    this.loading = this.read().finally(() => {
      this.loading = null;
    });
    return this.loading;
  }

  /** 마지막 시도에서 한 주기가 지났으면 다시 읽는다. */
  refreshIfStale(): Promise<void> {
    if (this.loading) {
      return this.loading;
    }
    if (Date.now() - this.lastAttemptAt < REFRESH_INTERVAL_MS) {
      return Promise.resolve();
    }
    return this.load();
  }

  expand(q: string): string[] {
    return expandWithEntries(q, this.entries);
  }

  private async read(): Promise<void> {
    this.lastAttemptAt = Date.now();
    try {
      this.entries = toDictionaryEntries(await this.repository.findActive());
    } catch (error) {
      this.logger.warn(
        `검색 사전을 읽지 못해 가진 사전을 그대로 쓴다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
}
