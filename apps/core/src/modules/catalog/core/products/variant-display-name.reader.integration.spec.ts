jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { DbService } from '@app/db';
import { DbTransaction } from '../../catalog.types';
import {
  catalogSchema,
  type PimSchema,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
} from '../../schema/catalog.schema';
import { VariantDisplayNameReader } from './variant-display-name.reader';

/**
 * 판매주문 줄에 적을 품목 이름 — 실 Postgres. 검증 대상이 조인·술어라 목으로는 못 본다.
 * 각 테스트가 트랜잭션을 열어 픽스처를 넣고 항상 롤백한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('VariantDisplayNameReader (실 Postgres)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: DbService<PimSchema>;
  let reader: VariantDisplayNameReader;

  beforeAll(() => {
    const connection = postgres(DATABASE_URL as string, { max: 1 });
    sql = connection;
    const drizzleDb = drizzle(connection, { schema: catalogSchema });
    db = {
      db: drizzleDb,
      run: <T>(fn: (t: DbTransaction) => Promise<T>, tx?: DbTransaction): Promise<T> =>
        tx ? fn(tx) : drizzleDb.transaction((t) => fn(t)),
    } as unknown as DbService<PimSchema>;
    reader = new VariantDisplayNameReader(db);
  });

  afterAll(async () => {
    await sql?.end();
  });

  async function inRollbackTx<T>(fn: (tx: DbTransaction) => Promise<T>): Promise<T> {
    let captured!: T;
    await expect(
      db.run(async (tx) => {
        captured = await fn(tx);
        throw new Rollback('intentional rollback');
      }),
    ).rejects.toThrow(Rollback);
    return captured;
  }

  async function seedVariant(
    tx: DbTransaction,
    opts: {
      versions?: Array<{ name: string; version: number; status?: 'active' | 'inactive'; deleted?: boolean }>;
      variantName?: string | null;
      variantStatus?: 'active' | 'inactive';
      masterDeleted?: boolean;
    } = {},
  ) {
    const masterId = randomUUID();
    const variantId = randomUUID();
    await tx.insert(productMasters).values({
      id: masterId,
      createdBy: null,
      ...(opts.masterDeleted ? { deletedAt: new Date() } : {}),
    });
    await tx.insert(productVariants).values({
      id: variantId,
      isDefault: true,
      status: opts.variantStatus ?? 'active',
      variantName: opts.variantName === undefined ? '50ml' : opts.variantName,
    });
    for (const v of opts.versions ?? [{ name: '앰플', version: 1 }]) {
      const [row] = await tx
        .insert(productMasterVersions)
        .values({
          masterId,
          name: v.name,
          version: v.version,
          status: v.status ?? 'active',
          ...(v.deleted ? { deletedAt: new Date() } : {}),
        })
        .returning({ id: productMasterVersions.id });
      await tx.insert(productMasterVariants).values({ masterId, variantId, versionId: row.id });
    }
    return variantId;
  }

  it('names a variant by its active product version', async () => {
    const { map, variantId } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx);
      return { map: await reader.namesOf([variantId], tx), variantId };
    });
    expect(map.get(variantId)).toBe('앰플 50ml');
  });

  it('uses the product name alone when the variant has no name', async () => {
    const { map, variantId } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx, { variantName: null });
      return { map: await reader.namesOf([variantId], tx), variantId };
    });
    expect(map.get(variantId)).toBe('앰플');
  });

  // 마스터마다 active 버전은 하나뿐(unique_master_active_version)이라 «최신»은 active 인 그 버전이다.
  it('uses the latest version name', async () => {
    const { map, variantId } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx, {
        versions: [
          { name: '옛 앰플', version: 1, status: 'inactive' },
          { name: '새 앰플', version: 2 },
          { name: '작업 중 앰플', version: 3, status: 'inactive' },
        ],
      });
      return { map: await reader.namesOf([variantId], tx), variantId };
    });
    expect(map.get(variantId)).toBe('새 앰플 50ml');
  });

  it('omits an inactive variant', async () => {
    const { map, variantId } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx, { variantStatus: 'inactive' });
      return { map: await reader.namesOf([variantId], tx), variantId };
    });
    expect(map.has(variantId)).toBe(false);
  });

  it('omits a deleted master', async () => {
    const { map, variantId } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx, { masterDeleted: true });
      return { map: await reader.namesOf([variantId], tx), variantId };
    });
    expect(map.has(variantId)).toBe(false);
  });

  it('omits a variant whose only version is deleted or not active', async () => {
    const { map, deleted, inactive } = await inRollbackTx(async (tx) => {
      const deleted = await seedVariant(tx, { versions: [{ name: '앰플', version: 1, deleted: true }] });
      const inactive = await seedVariant(tx, { versions: [{ name: '앰플', version: 1, status: 'inactive' }] });
      return { map: await reader.namesOf([deleted, inactive], tx), deleted, inactive };
    });
    expect(map.has(deleted)).toBe(false);
    expect(map.has(inactive)).toBe(false);
  });

  it('truncates to 255 characters and returns an empty map for no ids', async () => {
    const { map, variantId, empty } = await inRollbackTx(async (tx) => {
      const variantId = await seedVariant(tx, {
        versions: [{ name: '가'.repeat(200), version: 1 }],
        variantName: '나'.repeat(100),
      });
      return { map: await reader.namesOf([variantId], tx), variantId, empty: await reader.namesOf([], tx) };
    });
    expect(map.get(variantId)).toHaveLength(255);
    expect(empty.size).toBe(0);
  });
});
