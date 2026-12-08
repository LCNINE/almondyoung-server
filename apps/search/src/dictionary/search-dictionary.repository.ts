import { Injectable } from '@nestjs/common';
import { asc, desc, eq } from 'drizzle-orm';
import { DbService } from '@app/db';
import { InjectTypedDb } from '@app/db/decorators';
import { NewSearchDictionaryEntry, SearchDbSchema, SearchDictionaryEntry, searchDictionaryEntries } from '../db/schema';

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
    return this.db
      .select()
      .from(searchDictionaryEntries)
      .where(eq(searchDictionaryEntries.status, 'active'))
      .orderBy(asc(searchDictionaryEntries.createdAt), asc(searchDictionaryEntries.id));
  }

  /** 최근 수정순. status 를 주면 그 상태만. */
  async list(status?: SearchDictionaryEntry['status']): Promise<SearchDictionaryEntry[]> {
    const query = this.db.select().from(searchDictionaryEntries);
    const filtered = status ? query.where(eq(searchDictionaryEntries.status, status)) : query;
    return filtered.orderBy(desc(searchDictionaryEntries.updatedAt), asc(searchDictionaryEntries.id));
  }

  async findById(id: string): Promise<SearchDictionaryEntry | undefined> {
    const [row] = await this.db.select().from(searchDictionaryEntries).where(eq(searchDictionaryEntries.id, id));
    return row;
  }

  async insert(values: NewSearchDictionaryEntry): Promise<SearchDictionaryEntry> {
    const [row] = await this.db.insert(searchDictionaryEntries).values(values).returning();
    if (!row) {
      throw new Error('검색 사전 항목 insert 가 행을 돌려주지 않았습니다');
    }
    return row;
  }

  async update(id: string, set: Partial<NewSearchDictionaryEntry>): Promise<SearchDictionaryEntry | undefined> {
    const [row] = await this.db
      .update(searchDictionaryEntries)
      .set({ ...set, updatedAt: new Date() })
      .where(eq(searchDictionaryEntries.id, id))
      .returning();
    return row;
  }

  async remove(id: string): Promise<boolean> {
    const rows = await this.db
      .delete(searchDictionaryEntries)
      .where(eq(searchDictionaryEntries.id, id))
      .returning({ id: searchDictionaryEntries.id });
    return rows.length > 0;
  }
}
