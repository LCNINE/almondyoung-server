import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { SearchDbSchema, SearchDictionaryEntry, searchDictionaryEntries } from '../db/schema';

/** 검색 사전 항목 — search 논리 DB. */
@Injectable()
export class SearchDictionaryRepository {
  constructor(
    @InjectTypedDb<SearchDbSchema>()
    private readonly dbService: DbService<SearchDbSchema>,
  ) {}

  private get db() {
    return this.dbService.db;
  }

  /** 검색에 쓰이는(사용 중) 항목만. */
  async findActive(): Promise<SearchDictionaryEntry[]> {
    return this.db.select().from(searchDictionaryEntries).where(eq(searchDictionaryEntries.status, 'active'));
  }
}
