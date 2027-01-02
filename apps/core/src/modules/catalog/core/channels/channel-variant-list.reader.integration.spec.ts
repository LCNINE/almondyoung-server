jest.mock(
  '@packages/event-contracts',
  () => jest.requireActual<typeof import('@packages/event-contracts')>('@packages/event-contracts/index'),
  { virtual: true },
);

import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import type { DbService } from '@app/db';
import { type MergedSchema } from '../../../../platform/database/merged-schema';
import { DbTransaction } from '../../catalog.types';
import {
  catalogSchema,
  channelVariantListings,
  productMasters,
  productMasterVariants,
  productMasterVersions,
  productVariants,
  salesChannels,
} from '../../schema/catalog.schema';
import { ChannelVariantListReader } from './channel-variant-list.reader';
import { ChannelVariantListQueryDto } from './dto';

/**
 * 실행: `npm run test:core:integration:local -- channel-variant-list`
 * 각 테스트가 트랜잭션 안에서 픽스처를 넣고 항상 롤백한다.
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('채널별 품목 리스팅 목록 (실 Postgres)', () => {
  jest.setTimeout(120_000);

  let sql: postgres.Sql;
  let db: DbService<MergedSchema>;
  let reader: ChannelVariantListReader;

  beforeAll(() => {
    const connection = postgres(DATABASE_URL as string, { max: 1 });
    sql = connection;
    const drizzleDb = drizzle(connection, { schema: catalogSchema });

    db = {
      db: drizzleDb,
      run: <T>(fn: (t: DbTransaction) => Promise<T>, tx?: DbTransaction): Promise<T> =>
        tx ? fn(tx) : drizzleDb.transaction((t) => fn(t)),
    } as unknown as DbService<MergedSchema>;

    reader = new ChannelVariantListReader(db, { findByIds: async () => [] });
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

  function query(salesChannelId: string, extra: Partial<ChannelVariantListQueryDto> = {}): ChannelVariantListQueryDto {
    return Object.assign(new ChannelVariantListQueryDto(), { salesChannelId, limit: 200, ...extra });
  }

  async function seedProduct(
    tx: DbTransaction,
    tag: string,
    opts: { status?: 'active' | 'draft'; variantStatuses?: ('active' | 'inactive')[] } = {},
  ) {
    const masterId = randomUUID();
    await tx.insert(productMasters).values({ id: masterId, createdBy: null });
    const [version] = await tx
      .insert(productMasterVersions)
      .values({ masterId, name: `${tag}-${masterId.slice(0, 8)}`, status: opts.status ?? 'active' })
      .returning({ id: productMasterVersions.id });

    const variantIds: string[] = [];
    for (const [index, status] of (opts.variantStatuses ?? ['active']).entries()) {
      const variantId = randomUUID();
      await tx.insert(productVariants).values({ id: variantId, status, displayOrder: index, variantCode: `${tag}-${index}` });
      await tx.insert(productMasterVariants).values({ masterId, variantId, versionId: version.id });
      variantIds.push(variantId);
    }

    return { masterId, variantIds, productName: `${tag}-${masterId.slice(0, 8)}` };
  }

  async function seedChannel(tx: DbTransaction) {
    const site = `spec-${randomUUID().slice(0, 8)}`;
    const [channel] = await tx.insert(salesChannels).values({ site, name: '스펙 채널' }).returning({ id: salesChannels.id });
    return channel.id;
  }

  async function seedScenario(tx: DbTransaction) {
    const channelId = await seedChannel(tx);
    const otherChannelId = await seedChannel(tx);
    const tag = `cvl${randomUUID().slice(0, 6)}`;

    const linked = await seedProduct(tx, tag, { variantStatuses: ['active', 'active'] });
    const doubled = await seedProduct(tx, tag);
    await seedProduct(tx, tag, { variantStatuses: ['inactive'] });
    await seedProduct(tx, tag, { status: 'draft' });

    await tx.insert(channelVariantListings).values([
      { variantId: linked.variantIds[0], salesChannelId: channelId, channelItemId: `${tag}-A` },
      { variantId: linked.variantIds[1], salesChannelId: otherChannelId, channelItemId: `${tag}-other` },
      { variantId: doubled.variantIds[0], salesChannelId: channelId, channelItemId: `${tag}-50%`, isActive: false },
      { variantId: doubled.variantIds[0], salesChannelId: channelId, channelItemId: `${tag}-B` },
    ]);

    return { channelId, tag, linked, doubled };
  }

  it('판매 중 품목만, 리스팅이 둘이면 두 줄로 내고 연결 안 된 줄을 센다', async () => {
    const { result, tag, linked } = await inRollbackTx(async (tx) => {
      const scenario = await seedScenario(tx);
      return { ...scenario, result: await reader.list(query(scenario.channelId, { keyword: scenario.tag }), tx) };
    });

    expect(result.total).toBe(4);
    expect(result.unlinkedCount).toBe(1);
    expect(result.items).toHaveLength(4);
    expect(result.items.every((row) => row.productName.startsWith(tag))).toBe(true);

    const unlinked = result.items.find((row) => row.variantId === linked.variantIds[1]);
    expect(unlinked?.listing).toBeNull();
  });

  it('연결 안 됨만 고르면 다른 채널에만 연결된 품목이 나온다', async () => {
    const { result, linked } = await inRollbackTx(async (tx) => {
      const scenario = await seedScenario(tx);
      return {
        ...scenario,
        result: await reader.list(query(scenario.channelId, { keyword: scenario.tag, linkStatus: 'unlinked' }), tx),
      };
    });

    expect(result.items.map((row) => row.variantId)).toEqual([linked.variantIds[1]]);
  });

  it('노출 중지만 고르면 꺼 둔 리스팅 줄만 나온다', async () => {
    const result = await inRollbackTx(async (tx) => {
      const scenario = await seedScenario(tx);
      return reader.list(query(scenario.channelId, { keyword: scenario.tag, exposure: 'inactive' }), tx);
    });

    expect(result.items).toHaveLength(1);
    expect(result.items[0].listing?.isActive).toBe(false);
  });

  it('채널 상품 ID 는 정확히 같은 것만 찾고 % 를 글자로 본다', async () => {
    const { exact, wildcard, tag } = await inRollbackTx(async (tx) => {
      const scenario = await seedScenario(tx);
      return {
        tag: scenario.tag,
        exact: await reader.list(
          query(scenario.channelId, { keywordType: 'channel_item_id', keyword: `${scenario.tag}-A` }),
          tx,
        ),
        wildcard: await reader.list(query(scenario.channelId, { keyword: `${scenario.tag}%` }), tx),
      };
    });

    expect(exact.items.map((row) => row.listing?.channelItemId)).toEqual([`${tag}-A`]);
    expect(wildcard.total).toBe(0);
  });

  it('페이지를 나눠도 전체 건수는 그대로다', async () => {
    const result = await inRollbackTx(async (tx) => {
      const scenario = await seedScenario(tx);
      return reader.list(query(scenario.channelId, { keyword: scenario.tag, limit: 1, offset: 1 }), tx);
    });

    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(4);
  });
});
