import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import type { SearchDictionaryEntry } from '../db/schema';
import { SearchDictionaryService } from '../query/search-dictionary.service';
import { CleanDictionaryEntry, DictionaryEntryInput, cleanEntryInput, groupKey } from './dictionary-entry.rules';
import { SearchDictionaryRepository } from './search-dictionary.repository';

export type DictionaryEntryWriteInput = DictionaryEntryInput & { memo?: string | null };

/** 검색 사전 쓰기 — 입력 정리·겹침 검사·저장 뒤 메모리 사전 갱신. */
@Injectable()
export class SearchDictionaryManager {
  constructor(
    private readonly repository: SearchDictionaryRepository,
    private readonly dictionary: SearchDictionaryService,
  ) {}

  async create(input: DictionaryEntryWriteInput, actorId: string): Promise<SearchDictionaryEntry> {
    const clean = cleanEntryInput(input);
    await this.assertNoOverlap(clean);
    const row = await this.repository.insert({
      ...clean,
      memo: normalizeMemo(input.memo) ?? null,
      status: 'active',
      origin: 'human',
      createdBy: actorId,
      updatedBy: actorId,
    });
    await this.dictionary.load();
    return row;
  }

  async update(id: string, input: DictionaryEntryWriteInput, actorId: string): Promise<SearchDictionaryEntry> {
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new NotFoundError(`검색 사전 항목을 찾을 수 없습니다: ${id}`);
    }
    if (existing.kind !== input.kind) {
      throw new BadRequestError('항목의 종류는 바꿀 수 없습니다. 지우고 다시 등록해 주세요.');
    }
    const clean = cleanEntryInput(input);
    await this.assertNoOverlap(clean, id);
    const memo = normalizeMemo(input.memo);
    const row = await this.repository.update(id, {
      ...clean,
      ...(memo === undefined ? {} : { memo }),
      updatedBy: actorId,
    });
    if (!row) {
      throw new NotFoundError(`검색 사전 항목을 찾을 수 없습니다: ${id}`);
    }
    await this.dictionary.load();
    return row;
  }

  async remove(id: string): Promise<void> {
    if (!(await this.repository.remove(id))) {
      throw new NotFoundError(`검색 사전 항목을 찾을 수 없습니다: ${id}`);
    }
    await this.dictionary.load();
  }

  // 표가 작아 전부 읽어 견준다. 동시 등록은 DB 의 부분 유니크 인덱스가 한 번 더 막는다.
  private async assertNoOverlap(clean: CleanDictionaryEntry, exceptId?: string): Promise<void> {
    const rows = (await this.repository.list()).filter((row) => row.id !== exceptId && row.kind === clean.kind);
    if (clean.kind === 'one_way') {
      const same = rows.find((row) => row.sourceNorm === clean.sourceNorm);
      if (same) {
        throw new ConflictError(`이미 같은 손님 말이 있습니다: ${same.sourceTerm ?? ''}`);
      }
      return;
    }
    const key = groupKey(clean.terms);
    const same = rows.find((row) => groupKey(row.terms) === key);
    if (same) {
      throw new ConflictError(`이미 같은 묶음이 있습니다: ${same.terms.join(', ')}`);
    }
  }
}

/** undefined 는 그대로(수정 시 유지), null·빈 문자열은 null. */
function normalizeMemo(memo: string | null | undefined): string | null | undefined {
  if (memo === undefined) {
    return undefined;
  }
  const trimmed = memo?.trim();
  return trimmed ? trimmed : null;
}
