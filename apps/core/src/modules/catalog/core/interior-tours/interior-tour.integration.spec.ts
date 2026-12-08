import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { ConflictError, NotFoundError } from '@app/shared';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import type { DbTransaction } from '../../catalog.types';
import { InteriorTourManager } from './interior-tour.manager';
import { InteriorTourReader } from './interior-tour.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Database = PostgresJsDatabase<PimSchema>;

const ROLLBACK = new Error('rollback');

function dbServiceFor(database: Database): DbService<PimSchema> {
  return {
    db: database,
    run: (<T>(fn: (tx: DbTransaction) => Promise<T>, tx?: DbTransaction) =>
      tx ? fn(tx) : database.transaction((trx) => fn(trx as unknown as DbTransaction))) as never,
  } as unknown as DbService<PimSchema>;
}

describeIfDb('InteriorTour 저장/조회 (PostgreSQL 통합)', () => {
  jest.setTimeout(60_000);

  const PREFIX = `spec-interior-${randomUUID().slice(0, 8)}`;

  let client: postgres.Sql;
  let db: Database;
  let manager: InteriorTourManager;
  let reader: InteriorTourReader;

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: pimSchema });
    const dbService = dbServiceFor(db);
    reader = new InteriorTourReader(dbService);
    manager = new InteriorTourManager(
      dbService,
      reader,
      { tenantId: () => 'tenant-a' },
      { tenants: { find: () => ({ publicBucket: 'acme-public' }) } } as never,
    );
  });

  afterAll(async () => {
    await client.end();
  });

  async function inRollback(body: (trx: DbTransaction) => Promise<void>): Promise<void> {
    try {
      await db.transaction(async (trx) => {
        await body(trx as unknown as DbTransaction);

        throw ROLLBACK;
      });
    } catch (error) {
      if (error !== ROLLBACK) {
        throw error;
      }
    }
  }

  async function createCategory(trx: DbTransaction, name: string): Promise<string> {
    const [category] = await trx
      .insert(pimSchema.interiorTourCategories)
      .values({ name: `${PREFIX}-${name}`, sortOrder: 9000 })
      .returning({ id: pimSchema.interiorTourCategories.id });

    return category.id;
  }

  function input(categoryId: string, name: string, isPublished: boolean) {
    return { name: `${PREFIX}-${name}`, categoryId, photoFileIds: [randomUUID()], isPublished };
  }

  it('숨김 매장은 공개 조회에 나오지 않는다', () =>
    inRollback(async (trx) => {
      const categoryId = await createCategory(trx, 'cat');
      const shown = await manager.create(input(categoryId, 'shown', true), undefined, trx);
      const hidden = await manager.create(input(categoryId, 'hidden', false), undefined, trx);

      const published = await reader.findPublished(trx);
      const all = await reader.findAll(trx);

      expect(published.map((row) => row.id)).toContain(shown.id);
      expect(published.map((row) => row.id)).not.toContain(hidden.id);
      expect(all.map((row) => row.id)).toContain(hidden.id);
      await expect(reader.findPublishedById(hidden.id, trx)).rejects.toBeInstanceOf(NotFoundError);
      await expect(reader.findPublishedById(shown.id, trx)).resolves.toMatchObject({ id: shown.id });
    }));

  it('업종 이름을 바꾸면 매장 응답의 categoryName 이 바뀐다', () =>
    inRollback(async (trx) => {
      const categoryId = await createCategory(trx, 'cat');
      const tour = await manager.create(input(categoryId, 'rename', true), undefined, trx);
      const all = await reader.findCategories(trx);

      await manager.syncCategories(
        all.map((row) => ({ id: row.id, name: row.id === categoryId ? `${PREFIX}-renamed` : row.name })),
        all.map((row) => row.id),
        trx,
      );

      const row = await reader.findById(tour.id, trx);

      expect(row.categoryName).toBe(`${PREFIX}-renamed`);
    }));

  it('매장이 있는 업종은 지울 수 없다', () =>
    inRollback(async (trx) => {
      const categoryId = await createCategory(trx, 'cat');
      await manager.create(input(categoryId, 'guard', true), undefined, trx);
      const loaded = await reader.findCategories(trx);
      const others = loaded.filter((row) => row.id !== categoryId).map((row) => ({ id: row.id, name: row.name }));

      await expect(
        manager.syncCategories(
          others,
          loaded.map((row) => row.id),
          trx,
        ),
      ).rejects.toBeInstanceOf(ConflictError);

      const remaining = await trx
        .select()
        .from(pimSchema.interiorTourCategories)
        .where(eq(pimSchema.interiorTourCategories.id, categoryId));

      expect(remaining).toHaveLength(1);
    }));
});
