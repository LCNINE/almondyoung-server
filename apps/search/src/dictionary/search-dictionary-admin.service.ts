import { Injectable } from '@nestjs/common';
import type { SearchDictionaryEntry } from '../db/schema';
import { DictionaryEntryDto, DictionaryPreviewRowDto, UpsertDictionaryEntryDto } from '../dto/admin-dictionary.dto';
import { SearchDictionaryManager } from './search-dictionary.manager';
import { SearchDictionaryReader } from './search-dictionary.reader';

const toDto = (row: SearchDictionaryEntry): DictionaryEntryDto => ({
  id: row.id,
  kind: row.kind,
  sourceTerm: row.sourceTerm,
  terms: row.terms,
  status: row.status,
  origin: row.origin,
  evidenceCount: row.evidenceCount,
  memo: row.memo,
  updatedAt: row.updatedAt.toISOString(),
});

@Injectable()
export class SearchDictionaryAdminService {
  constructor(
    private readonly reader: SearchDictionaryReader,
    private readonly manager: SearchDictionaryManager,
  ) {}

  async list(status?: SearchDictionaryEntry['status']): Promise<DictionaryEntryDto[]> {
    return (await this.reader.list(status)).map(toDto);
  }

  preview(terms: string[]): Promise<DictionaryPreviewRowDto[]> {
    return this.reader.preview(terms);
  }

  async create(dto: UpsertDictionaryEntryDto, actorId: string): Promise<DictionaryEntryDto> {
    return toDto(await this.manager.create(dto, actorId));
  }

  async update(id: string, dto: UpsertDictionaryEntryDto, actorId: string): Promise<DictionaryEntryDto> {
    return toDto(await this.manager.update(id, dto, actorId));
  }

  remove(id: string): Promise<void> {
    return this.manager.remove(id);
  }
}
