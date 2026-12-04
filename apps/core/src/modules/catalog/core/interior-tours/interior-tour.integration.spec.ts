import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle, PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { eq, inArray } from 'drizzle-orm';
import type { DbService } from '@app/db';
import { ConflictError, NotFoundError } from '@app/shared';
import { type PimSchema, pimSchema } from '../../schema/catalog.schema';
import type { DbTransaction } from '../../catalog.types';
import { InteriorTourManager } from './interior-tour.manager';
import { InteriorTourReader } from './interior-tour.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

type Database = PostgresJsDatabase<PimSchema>;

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
  let categoryId: string;

  beforeAll(async () => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: pimSchema });
    const dbService = dbServiceFor(db);
    reader = new InteriorTourReader(dbService);
    manager = new InteriorTourManager(dbService, reader);

    const [category] = await db
      .insert(pimSchema.interiorTourCategories)
      .values({ name: `${PREFIX}-cat`, sortOrder: 9000 })
      .returning({ id: pimSchema.interiorTourCategories.id });
    categoryId = category.id;
  });

  afterAll(async () => {
    const ours = (await db.select().from(pimSchema.interiorTourCategories))
      .filter((row) => row.name.startsWith(PREFIX))
      .map((row) => row.id);

    await db.delete(pimSchema.interiorTours).where(inArray(pimSchema.interiorTours.categoryId, ours));
    await db.delete(pimSchema.interiorTourCategories).where(inArray(pimSchema.interiorTourCategories.id, ours));
    await client.end();
  });

  function input(name: string, isPublished: boolean) {
    return { name: `${PREFIX}-${name}`, categoryId, photoFileIds: [randomUUID()], isPublished };
  }

  it('숨김 매장은 공개 조회에 나오지 않는다', async () => {
    const shown = await manager.create(input('shown', true));
    const hidden = await manager.create(input('hidden', false));

    const published = await reader.findPublished();
    const all = await reader.findAll();

    expect(published.map((row) => row.id)).toContain(shown.id);
    expect(published.map((row) => row.id)).not.toContain(hidden.id);
    expect(all.map((row) => row.id)).toContain(hidden.id);
    await expect(reader.findPublishedById(hidden.id)).rejects.toBeInstanceOf(NotFoundError);
    await expect(reader.findPublishedById(shown.id)).resolves.toMatchObject({ id: shown.id });
  });

  it('업종 이름을 바꾸면 매장 응답의 categoryName 이 바뀐다', async () => {
    const tour = await manager.create(input('rename', true));

    await manager.syncCategories([
      ...(await reader.findCategories())
        .filter((row) => row.id !== categoryId)
        .map((row) => ({ id: row.id, name: row.name })),
      { id: categoryId, name: `${PREFIX}-cat-renamed` },
    ]);

    const row = await reader.findById(tour.id);

    expect(row.categoryName).toBe(`${PREFIX}-cat-renamed`);
  });

  it('매장이 있는 업종은 지울 수 없다', async () => {
    await manager.create(input('guard', true));
    const others = (await reader.findCategories())
      .filter((row) => row.id !== categoryId)
      .map((row) => ({ id: row.id, name: row.name }));

    await expect(manager.syncCategories(others)).rejects.toBeInstanceOf(ConflictError);
    await expect(
      db.select().from(pimSchema.interiorTourCategories).where(eq(pimSchema.interiorTourCategories.id, categoryId)),
    ).resolves.toHaveLength(1);
  });
});
