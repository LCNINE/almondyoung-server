import { randomUUID } from 'crypto';
import { DbService } from '@app/db';
import { eq } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { ReservationOrderCandidatesQueryDto } from '../dto/reservation/order-candidates-query.dto';
import { ReservationOrderCandidatesReader } from './reservation-order-candidates.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const OTHER_DATABASE_URL = process.env.OTHER_DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

if (process.env.REQUIRE_RESERVATION_ORDER_CANDIDATES_DB === '1' && !DATABASE_URL) {
  throw new Error('REQUIRE_RESERVATION_ORDER_CANDIDATES_DB=1 requires DATABASE_URL');
}
if (process.env.REQUIRE_RESERVATION_ORDER_CANDIDATES_DB === '1' && !OTHER_DATABASE_URL) {
  throw new Error('REQUIRE_RESERVATION_ORDER_CANDIDATES_DB=1 requires OTHER_DATABASE_URL');
}

class Rollback extends Error {}

describeIfDb('reservation order candidates (DB integration)', () => {
  let dbService: DbService<typeof wmsSchema>;
  let otherDbService: DbService<typeof wmsSchema> | undefined;
  let reader: ReservationOrderCandidatesReader;

  beforeAll(() => {
    if (!DATABASE_URL) return;

    dbService = new DbService({ connectionString: DATABASE_URL }, wmsSchema);
    reader = new ReservationOrderCandidatesReader(dbService);

    if (OTHER_DATABASE_URL) otherDbService = new DbService({ connectionString: OTHER_DATABASE_URL }, wmsSchema);
  });

  afterAll(async () => {
    await dbService?.onApplicationShutdown();
    await otherDbService?.onApplicationShutdown();
  });

  async function inRollbackTx(fn: (tx: DbTx) => Promise<void>) {
    await expect(
      dbService.run(async (tx) => {
        await fn(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  function query(orderNo: string, limit = 20, offset = 0): ReservationOrderCandidatesQueryDto {
    return Object.assign(new ReservationOrderCandidatesQueryDto(), { orderNo, limit, offset });
  }

  it('정확한 번호만 찾아 SO 후보와 0/1 FO를 페이지로 반환하며 민감 필드를 싣지 않는다', async () => {
    await inRollbackTx(async (tx) => {
      const displayNo = String(Math.floor(Math.random() * 90000000) + 10000000);
      const sharedChannelNo = `C-${randomUUID()}`;
      const [first, second, channelOnly, partial] = await tx
        .insert(wmsTables.salesOrders)
        .values([
          {
            channelOrderId: sharedChannelNo,
            displayOrderNo: displayNo,
            salesChannel: 'naver',
            shippingAddress: { recipientName: 'secret' },
            customerName: 'secret',
            totalAmount: 123,
            memo: 'secret',
            orderDate: new Date(),
          },
          {
            channelOrderId: sharedChannelNo,
            displayOrderNo: displayNo,
            salesChannel: 'coupang',
            shippingAddress: { recipientName: 'secret' },
            customerName: 'secret',
            orderDate: new Date(),
          },
          {
            channelOrderId: `OTHER-${randomUUID()}`,
            displayOrderNo: null,
            salesChannel: '3pl',
            shippingAddress: {},
            orderDate: new Date(),
          },
          {
            channelOrderId: `PART-${displayNo}`,
            displayOrderNo: `1${displayNo}`,
            salesChannel: '3pl',
            shippingAddress: {},
            orderDate: new Date(),
          },
        ])
        .returning();
      const [fulfillmentOrder] = await tx
        .insert(wmsTables.fulfillmentOrders)
        .values({ salesOrderId: first.id, status: 'created' })
        .returning();

      const byDisplay = await reader.list(query(`#00${displayNo}`, 1), tx);
      const secondPage = await reader.list(query(`20261130-${displayNo}`, 1, 1), tx);
      const byChannel = await reader.list(query(sharedChannelNo), tx);
      const partialDisplay = await reader.list(query(displayNo.slice(0, -1)), tx);
      const partialChannel = await reader.list(query(sharedChannelNo.slice(0, -1)), tx);

      expect(byDisplay.total).toBe(2);
      expect(byDisplay.items).toHaveLength(1);
      expect(secondPage.total).toBe(2);
      expect(secondPage.items).toHaveLength(1);
      expect(new Set([...byDisplay.items, ...secondPage.items].map((item) => item.salesOrderId))).toEqual(
        new Set([first.id, second.id]),
      );
      expect(byChannel.total).toBe(2);
      expect(byChannel.items.map((item) => item.salesOrderId)).toEqual(expect.arrayContaining([first.id, second.id]));
      expect(byChannel.items.find((item) => item.salesOrderId === first.id)).toMatchObject({
        fulfillmentOrderId: fulfillmentOrder.id,
        fulfillmentStatus: 'created',
      });
      expect(byChannel.items.find((item) => item.salesOrderId === second.id)).toMatchObject({
        fulfillmentOrderId: null,
        fulfillmentStatus: null,
      });
      expect(Object.keys(byChannel.items[0]).sort()).toEqual(
        [
          'salesOrderId',
          'displayOrderNo',
          'channelOrderId',
          'salesChannel',
          'fulfillmentOrderId',
          'fulfillmentStatus',
        ].sort(),
      );
      expect(partialDisplay.items).toEqual([]);
      expect(partialChannel.items).toEqual([]);
      expect(await reader.list(query(channelOnly.channelOrderId), tx)).toMatchObject({
        total: 1,
        items: [{ salesOrderId: channelOnly.id, fulfillmentOrderId: null }],
      });
      expect(await reader.list(query(partial.channelOrderId), tx)).toMatchObject({ total: 1 });
    });
  });

  const itWithSecondDb = OTHER_DATABASE_URL ? it : it.skip;

  itWithSecondDb('주입된 테넌트 DB 밖의 같은 채널 주문번호는 섞지 않는다', async () => {
    if (!otherDbService) throw new Error('OTHER_DATABASE_URL is required for tenant scope check');

    const channelOrderId = `TENANT-${randomUUID()}`;
    const [first] = await dbService.db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId,
        displayOrderNo: null,
        salesChannel: 'naver',
        shippingAddress: {},
        orderDate: new Date(),
      })
      .returning();
    const [other] = await otherDbService.db
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId,
        displayOrderNo: null,
        salesChannel: 'naver',
        shippingAddress: {},
        orderDate: new Date(),
      })
      .returning();

    try {
      const firstResult = await reader.list(query(channelOrderId));
      const otherResult = await new ReservationOrderCandidatesReader(otherDbService).list(query(channelOrderId));

      expect(firstResult).toMatchObject({ total: 1, items: [{ salesOrderId: first.id }] });
      expect(otherResult).toMatchObject({ total: 1, items: [{ salesOrderId: other.id }] });
      expect(first.id).not.toBe(other.id);
    } finally {
      await dbService.db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, first.id));
      await otherDbService.db.delete(wmsTables.salesOrders).where(eq(wmsTables.salesOrders.id, other.id));
    }
  });
});
