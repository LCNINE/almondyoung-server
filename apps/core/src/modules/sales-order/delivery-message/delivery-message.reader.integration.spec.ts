import { eq } from 'drizzle-orm';
import { inRollbackTx, makeDb, makeDbService } from '../../fulfillment/services/__support__';
import {
  seedBox,
  seedFo,
  seedOrder,
  seedWaybill,
  seedWorld,
} from '../../fulfillment/order-progress/__support__/order-progress.fixtures';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { DeliveryMessagePhraseManager } from './delivery-message-phrase.manager';
import { DeliveryMessageReader } from './delivery-message.reader';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

// 실제 주문과 섞이지 않는 기간
const DAY = '2001-03-05';

type OrderOver = Partial<typeof wmsTables.salesOrders.$inferInsert>;

describeIfDb('DeliveryMessageReader', () => {
  jest.setTimeout(60_000);

  const { sql: client, db } = makeDb(DATABASE_URL ?? '');
  const reader = new DeliveryMessageReader(makeDbService(db));
  const manager = new DeliveryMessagePhraseManager(makeDbService(db));

  afterAll(async () => {
    await client.end();
  });

  const at = (time: string) => new Date(`${DAY}T${time}+09:00`);

  async function phrases(tx: DbTx, values: string[]) {
    await tx.delete(wmsTables.deliveryMessagePhrases);

    for (const [index, phrase] of values.entries()) {
      await tx.insert(wmsTables.deliveryMessagePhrases).values({ phrase, createdAt: new Date(index) });
    }
  }

  async function order(tx: DbTx, note: string | null, over: OrderOver = {}) {
    const seeded = await seedOrder(tx);
    await tx
      .update(wmsTables.salesOrders)
      .set({
        orderDate: at('12:00:00'),
        shippingAddress: { recipientName: '받는분', deliveryNote: note },
        ...over,
      })
      .where(eq(wmsTables.salesOrders.id, seeded.salesOrderId));

    return seeded;
  }

  async function list(tx: DbTx, over: Partial<ListDeliveryMessagesQueryDto> = {}, canSearchRecipient = true) {
    const query = Object.assign(
      new ListDeliveryMessagesQueryDto(),
      { from: DAY, to: DAY, highlightedOnly: false },
      over,
    );
    const page = await reader.list(query, canSearchRecipient, tx);

    return { ...page, ids: page.items.map((item) => item.salesOrderId) };
  }

  it('메시지가 없거나 빈칸인 주문과 취소 주문은 뺀다', () =>
    inRollbackTx(db, async (tx) => {
      const kept = await order(tx, ' 빨리 주세요 ');
      await order(tx, null);
      await order(tx, ' \n ');
      await order(tx, '빨리', { shippingAddress: { recipientName: '받는분' } });
      await order(tx, '빨리', { status: 'cancelled' });

      const page = await list(tx);

      expect(page.ids).toEqual([kept.salesOrderId]);
      expect(page.items[0]).toMatchObject({
        recipientName: '받는분',
        firstProductName: 'OP',
        productCount: 1,
        totalQty: 1,
        note: '빨리 주세요',
        entranceHidden: false,
      });
    }));

  it('KST 날짜 양끝을 포함하고 최근 주문부터 준다', () =>
    inRollbackTx(db, async (tx) => {
      const first = await order(tx, '빨리', { orderDate: at('00:00:00') });
      const last = await order(tx, '빨리', { orderDate: at('23:59:59.999') });
      await order(tx, '빨리', { orderDate: new Date(at('00:00:00').getTime() - 1) });
      await order(tx, '빨리', { orderDate: new Date(at('23:59:59.999').getTime() + 1) });

      expect((await list(tx)).ids).toEqual([last.salesOrderId, first.salesOrderId]);
    }));

  it('강조만과 전체를 가른다', () =>
    inRollbackTx(db, async (tx) => {
      await phrases(tx, ['빨리', '제조일', '쇼핑백']);

      for (const phrase of ['빨리', '제조일', '쇼핑백']) {
        await order(tx, `${phrase} 부탁해요`);
      }

      await order(tx, '문 앞');

      const counts = { total: 4, highlightedTotal: 3, highlightPhrases: ['빨리', '제조일', '쇼핑백'] };
      const highlighted = await list(tx, { highlightedOnly: true });
      const all = await list(tx);

      expect(highlighted).toMatchObject({ ...counts, matchedTotal: 3 });
      expect(highlighted.ids).toHaveLength(3);
      expect(all).toMatchObject({ ...counts, matchedTotal: 4 });
      expect(all.ids).toHaveLength(4);
    }));

  it('문구가 없으면 강조 주문도 없다', () =>
    inRollbackTx(db, async (tx) => {
      await phrases(tx, []);
      await order(tx, '빨리');

      const empty = { total: 1, highlightedTotal: 0, highlightPhrases: [] };

      expect(await list(tx, { highlightedOnly: true })).toMatchObject({ ...empty, matchedTotal: 0, ids: [] });
      expect(await list(tx)).toMatchObject({ ...empty, matchedTotal: 1 });
    }));

  it('문구의 %와 _ 는 글자 그대로 찾는다', () =>
    inRollbackTx(db, async (tx) => {
      await phrases(tx, ['빨%리', '제_일']);
      await order(tx, '빨리 제조일');
      const matched = await order(tx, '빨%리');

      expect((await list(tx, { highlightedOnly: true })).ids).toEqual([matched.salesOrderId]);
    }));

  it('문구를 넣고 지운다', () =>
    inRollbackTx(db, async (tx) => {
      await phrases(tx, ['빨리']);
      const added = await manager.create(' 문자  먼저 ', null, tx);

      expect((await reader.listPhrases(tx)).map((item) => item.phrase)).toEqual(['빨리', '문자 먼저']);
      await expect(manager.create('문자 먼저', null, tx)).rejects.toThrow(ConflictError);

      await manager.remove(added.id, tx);

      expect((await reader.listPhrases(tx)).map((item) => item.phrase)).toEqual(['빨리']);
      await expect(manager.remove(added.id, tx)).rejects.toThrow(NotFoundError);
    }));

  it('문구는 30개까지 넣는다', () =>
    inRollbackTx(db, async (tx) => {
      await phrases(
        tx,
        Array.from({ length: 29 }, (_, index) => '가'.repeat(index + 1)),
      );

      await manager.create('문자', null, tx);
      await expect(manager.create('메모', null, tx)).rejects.toThrow(BadRequestError);
    }));

  it('살아 있는 송장이 하나라도 있으면 송장 후다', () =>
    inRollbackTx(db, async (tx) => {
      const world = await seedWorld(tx);
      const boxed = async (statuses: Array<'voided' | 'registered'>) => {
        const seeded = await order(tx, '빨리');
        const fo = await seedFo(tx, world, seeded);

        for (const status of statuses) {
          const box = await seedBox(tx, world, [fo.foItemId], { status: 'planned' });
          await seedWaybill(tx, box.shipmentId, status);
        }

        return seeded.salesOrderId;
      };

      const unboxed = (await order(tx, '빨리')).salesOrderId;
      const voided = await boxed(['voided']);
      const live = await boxed(['voided', 'registered']);

      expect((await list(tx, { stage: 'after_waybill' })).ids).toEqual([live]);
      expect((await list(tx, { stage: 'before_waybill' })).ids.sort()).toEqual([unboxed, voided].sort());
      expect((await list(tx, { stage: 'all' })).total).toBe(3);
    }));

  it('주문번호와 수령자로 찾고, 이름을 볼 수 없으면 이름으로는 찾지 않는다', () =>
    inRollbackTx(db, async (tx) => {
      const target = await order(tx, '빨리', {
        displayOrderNo: '3900',
        shippingAddress: { recipientName: '홍%동', deliveryNote: '빨리' },
      });
      await order(tx, '빨리', { displayOrderNo: '13900' });

      const ids = [target.salesOrderId];

      expect((await list(tx, { keywordType: 'orderNo', keyword: '20010305-3900' })).ids).toEqual(ids);
      expect((await list(tx, { keywordType: 'recipient', keyword: '%' })).ids).toEqual(ids);
      expect((await list(tx, { keyword: '홍%' })).ids).toEqual(ids);
      expect((await list(tx, { keyword: '홍%' }, false)).ids).toEqual([]);
      expect((await list(tx, { keywordType: 'recipient', keyword: '홍%' }, false)).ids).toEqual([]);
      expect((await list(tx, { keyword: '#3900' }, false)).ids).toEqual(ids);
    }));

  it('판매처로 거르고 쪽을 나눈다', () =>
    inRollbackTx(db, async (tx) => {
      const orders = [
        await order(tx, '빨리', { orderDate: at('01:00:00') }),
        await order(tx, '빨리', { orderDate: at('02:00:00') }),
        await order(tx, '빨리', { orderDate: at('03:00:00') }),
      ];
      await order(tx, '빨리', { salesChannel: 'naver' });

      const page = await list(tx, { salesChannel: 'medusa', limit: 2, offset: 2 });

      expect(page.ids).toEqual([orders[0].salesOrderId]);
      expect(page.matchedTotal).toBe(3);
    }));
});
