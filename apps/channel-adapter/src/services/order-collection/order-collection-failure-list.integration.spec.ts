// eslint-disable-next-line @typescript-eslint/no-require-imports -- postgres publishes `export =`; Jest compiles CJS.
import postgres = require('postgres');
import { drizzle } from 'drizzle-orm/postgres-js';
import { eq, sql } from 'drizzle-orm';
import { OrderCollectionFailureService } from './order-collection-failure.service';
import {
  CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
  COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
  ORDER_COLLECTION_PROCESSING_FAILED,
} from './channel-order-provider.interface';
import { orderCollectionFailures } from '../../schema';

/**
 * 실행:
 *   DATABASE_URL=postgresql://postgres:postgres@localhost:5432/channel_adapter \
 *   npx jest --runInBand apps/channel-adapter/src/services/order-collection/order-collection-failure-list.integration.spec.ts
 */
const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('격리 목록 조건 (PostgreSQL integration)', () => {
  jest.setTimeout(60_000);
  let client: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let service: OrderCollectionFailureService;
  const channel = `spec-${Math.random().toString(36).slice(2, 10)}`;

  beforeAll(async () => {
    client = postgres(DATABASE_URL as string, { max: 2, prepare: false });
    db = drizzle(client);
    service = new OrderCollectionFailureService({ db } as never);

    const insert = (externalOrderId: string, reason: string, createdAtUtc: string) =>
      db.insert(orderCollectionFailures).values({
        channel,
        externalOrderId,
        reason,
        affectedLineIds: [],
        rawOrder: {},
        sourceUpdatedAt: new Date(),
        status: 'quarantined',
        createdAt: sql`${createdAtUtc}::timestamp`,
      });

    await insert('before-kst-day', CHANNEL_PRODUCT_IDENTIFICATION_FAILED, '2026-12-13 14:59:59');
    await insert('kst-day-start', CHANNEL_PRODUCT_IDENTIFICATION_FAILED, '2026-12-13 15:00:00');
    await insert('kst-day-end', COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED, '2026-12-14 14:59:59');
    await insert('after-kst-day', ORDER_COLLECTION_PROCESSING_FAILED, '2026-12-14 15:00:00');
  });

  afterAll(async () => {
    await db.delete(orderCollectionFailures).where(eq(orderCollectionFailures.channel, channel));
    await client.end({ timeout: 0 });
  });

  const ids = (rows: { externalOrderId: string }[]) => rows.map((row) => row.externalOrderId).sort();

  it('KST 하루는 그날 00:00 부터 다음 날 00:00 전까지다', async () => {
    const filter = { channel, createdFrom: '2026-12-14', createdTo: '2026-12-14' };

    expect(ids(await service.list(filter))).toEqual(['kst-day-end', 'kst-day-start']);
    await expect(service.count(filter)).resolves.toBe(2);
  });

  it('사유를 여러 개 고를 수 있다', async () => {
    const rows = await service.list({
      channel,
      reasons: [CHANNEL_PRODUCT_IDENTIFICATION_FAILED, ORDER_COLLECTION_PROCESSING_FAILED],
    });

    expect(ids(rows)).toEqual(['after-kst-day', 'before-kst-day', 'kst-day-start']);
  });

  it('주문번호는 정확히 같은 것만 찾는다', async () => {
    expect(ids(await service.list({ channel, externalOrderId: 'kst-day' }))).toEqual([]);
    expect(ids(await service.list({ channel, externalOrderId: 'kst-day-end' }))).toEqual(['kst-day-end']);
  });

  it('전체 건수는 limit 과 상관없다', async () => {
    expect(await service.list({ channel, limit: 1 })).toHaveLength(1);
    await expect(service.count({ channel })).resolves.toBe(4);
  });
});
