import { randomUUID } from 'crypto';
import { ConflictError } from '@app/shared';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb } from '../../fulfillment/services/__support__';
import { ambientDbService } from '../../fulfillment/services/__support__/simple-outbound-wiring';
import { OrderWorkViewReader } from '../order-work-view/order-work-view.reader';
import { salesOrderListWhere } from '../services/sales-order-list-filter';
import { ManualOrderInputBatchManager } from './manual-order-input-batch.manager';
import { ManualOrderVendorCategoriesManager } from './manual-order-vendor-categories.manager';
import { ManualOrderVendorCategoriesReader } from './manual-order-vendor-categories.reader';
import { ManualOrderVendorsManager } from './manual-order-vendors.manager';
import { ManualOrderVendorsReader } from './manual-order-vendors.reader';
import { OrderInputsReader } from './order-inputs.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

// 다른 데이터와 섞이지 않게 실제 주문이 없는 먼 날짜를 쓴다
const DATE = '2001-03-05';

describeIfDb('수기 주문 판매처 입력 (DB integration, rollback-only)', () => {
  jest.setTimeout(120_000);
  const { sql: client, db } = makeDb(DATABASE_URL ?? '');

  afterAll(async () => {
    await client.end();
  });

  function wire(tx: DbTx) {
    const dbService = ambientDbService(tx);
    const vendors = new ManualOrderVendorsReader(dbService);

    return {
      vendors,
      manager: new ManualOrderVendorsManager(dbService, vendors),
      categories: new ManualOrderVendorCategoriesManager(dbService),
      categoryReader: new ManualOrderVendorCategoriesReader(dbService),
      batches: new ManualOrderInputBatchManager(dbService),
      inputs: new OrderInputsReader(dbService),
      workView: new OrderWorkViewReader(dbService),
    };
  }

  async function insertOrder(tx: DbTx, values: Partial<typeof wmsTables.salesOrders.$inferInsert>) {
    const [order] = await tx
      .insert(wmsTables.salesOrders)
      .values({
        channelOrderId: randomUUID(),
        salesChannel: '3pl',
        status: 'confirmed',
        shippingAddress: {},
        totalAmount: 1000,
        orderDate: new Date(`${DATE}T12:00:00+09:00`),
        createdAt: new Date(`${DATE}T12:00:00+09:00`),
        ...values,
      })
      .returning();

    return order;
  }

  it('판매처 이름은 하나뿐이고 열 설정을 저장한다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, vendors } = wire(tx);
      const name = `예시 ${randomUUID()}`;
      const vendor = await manager.create({ name }, tx);

      await expect(manager.create({ name }, tx)).rejects.toThrow(ConflictError);

      const columns = {
        orderNo: 'A',
        recipientName: 'B',
        recipientPhone: 'C',
        postalCode: 'D',
        roadAddress: 'E',
        productName: 'F',
        quantity: 'G',
      };

      await manager.saveColumnMapping(vendor.id, { headerRow: 1, columns }, tx);
      await manager.update(vendor.id, { isActive: false }, tx);

      expect(await vendors.getOrThrow(vendor.id, tx)).toMatchObject({
        name,
        isActive: false,
        columnMapping: { headerRow: 1, columns },
      });
      await expect(
        wire(tx).batches.create({ vendorId: vendor.id, fileName: 'a.xlsx', totalCount: 1 }, randomUUID(), null, tx),
      ).rejects.toThrow('사용하지 않는 판매처');
    });
  });

  it('분류를 지우면 든 판매처는 미분류가 된다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, vendors, categories, categoryReader } = wire(tx);
      const name = randomUUID();
      const category = await categories.create(name, tx);
      const vendor = await manager.create({ name: `예시 ${randomUUID()}`, categoryId: category.id }, tx);

      await expect(categories.create(name, tx)).rejects.toThrow(ConflictError);
      expect(await categoryReader.list(tx)).toContainEqual({ id: category.id, name, vendorCount: 1 });

      await categories.remove(category.id, tx);

      expect((await vendors.getOrThrow(vendor.id, tx)).categoryId).toBeNull();
      await expect(manager.update(vendor.id, { categoryId: category.id }, tx)).rejects.toThrow(
        '판매처 분류를 찾을 수 없습니다.',
      );
    });
  });

  it('이름을 바꿀 때 겹치면 충돌로 알린다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager } = wire(tx);
      const first = await manager.create({ name: `예시 ${randomUUID()}` }, tx);
      const second = await manager.create({ name: `예시 ${randomUUID()}` }, tx);

      await expect(tx.transaction((sp) => manager.update(second.id, { name: first.name }, sp))).rejects.toThrow(
        ConflictError,
      );
    });
  });

  it('상품 매칭은 같은 상품이면 덮어쓰고 요청 순서대로 돌려준다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, vendors } = wire(tx);
      const vendor = await manager.create({ name: `예시 ${randomUUID()}` }, tx);
      const [before, after, red] = [randomUUID(), randomUUID(), randomUUID()];
      const plain = { sourceName: '상품', sourceOption: '' };
      const option = { sourceName: '상품', sourceOption: '빨강' };

      await manager.upsertMatches(vendor.id, [{ ...plain, variantId: before }], tx);
      await manager.upsertMatches(
        vendor.id,
        [
          { ...plain, variantId: before },
          { ...option, variantId: red },
          { ...plain, variantId: after },
        ],
        tx,
      );

      expect(
        await vendors.findMatches(vendor.id, [{ sourceName: '없음', sourceOption: '' }, option, plain], tx),
      ).toEqual([
        { sourceName: '없음', sourceOption: '', variantId: null },
        { ...option, variantId: red },
        { ...plain, variantId: after },
      ]);
    });
  });

  it('이 판매처에 이미 있는 주문번호만 찾는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, vendors } = wire(tx);
      const [mine, other] = [
        await manager.create({ name: `예시 ${randomUUID()}` }, tx),
        await manager.create({ name: `예시 ${randomUUID()}` }, tx),
      ];

      await insertOrder(tx, { channelOrderId: `${mine.id}:A-1`, manualVendorId: mine.id });
      await insertOrder(tx, { channelOrderId: `${mine.id}:A-2`, manualVendorId: mine.id, status: 'cancelled' });
      await insertOrder(tx, { channelOrderId: `${other.id}:A-3`, manualVendorId: other.id });
      await insertOrder(tx, { channelOrderId: `${mine.id}:A-4`, salesChannel: 'naver' });

      const found = await vendors.findExistingOrderNos(mine.id, ['A-1', 'A-2', 'A-3', 'A-4', 'A-5'], tx);

      expect(found.sort()).toEqual(['A-1', 'A-2']);
    });
  });

  it('차수와 요약을 한국 날짜로 묶는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, inputs } = wire(tx);
      const vendor = await manager.create({ name: `예시 ${randomUUID()}` }, tx);
      const [filled, empty] = await tx
        .insert(wmsTables.manualOrderInputBatches)
        .values([
          {
            vendorId: vendor.id,
            fileName: 'filled.xlsx',
            totalCount: 3,
            createdBy: randomUUID(),
            createdAt: new Date(`${DATE}T10:30:00+09:00`),
          },
          {
            vendorId: vendor.id,
            fileName: 'empty.xlsx',
            totalCount: 2,
            createdBy: randomUUID(),
            createdAt: new Date(`${DATE}T11:00:00+09:00`),
          },
        ])
        .returning();
      const at = (time: string) => ({ createdAt: new Date(`${DATE}T${time}+09:00`) });

      await insertOrder(tx, { salesChannel: 'medusa', ...at('00:00:00') });
      await insertOrder(tx, { salesChannel: 'medusa', status: 'cancelled', ...at('00:59:59.999') });
      await insertOrder(tx, { salesChannel: 'medusa', ...at('01:00:00') });
      await insertOrder(tx, { manualVendorId: vendor.id, manualInputBatchId: filled.id, ...at('10:31:00') });
      await insertOrder(tx, { manualVendorId: vendor.id, manualInputBatchId: filled.id, ...at('10:32:00') });
      await insertOrder(tx, { manualVendorId: vendor.id, ...at('13:10:00') });
      await insertOrder(tx, { totalAmount: null, ...at('23:59:59.999') });
      await insertOrder(tx, {
        salesChannel: 'medusa',
        createdAt: new Date('2001-03-06T00:00:00+09:00'),
        orderDate: new Date('2001-03-06T00:00:00+09:00'),
      });

      const rounds = await inputs.rounds({ date: DATE }, tx);

      expect(rounds.map((row) => [row.round, row.kind, row.channel, row.vendorId, row.orderCount, row.amount])).toEqual(
        [
          [1, 'channel', 'medusa', null, 2, 2000],
          [2, 'channel', 'medusa', null, 1, 1000],
          [3, 'excel', '3pl', vendor.id, 2, 2000],
          [4, 'excel', '3pl', vendor.id, 0, 0],
          [5, 'direct', '3pl', vendor.id, 1, 1000],
          [6, 'direct', '3pl', null, 1, 0],
        ],
      );
      expect(rounds[3]).toMatchObject({ batchId: empty.id, fileName: 'empty.xlsx', totalCount: 2 });
      expect(rounds[0].at).toEqual(new Date(`${DATE}T00:00:00+09:00`));

      const summary = await inputs.summary(DATE, tx);

      expect(summary.channels[0]).toEqual({ channel: 'medusa', orderCount: 3, amount: 3000 });
      expect(summary.vendors.find((row) => row.vendorId === vendor.id)).toMatchObject({ orderCount: 3, amount: 3000 });
      expect(summary.unassigned).toEqual({ orderCount: 1, amount: 0 });
      expect(summary.total).toEqual({ orderCount: 7, amount: 6000 });
    });
  });

  it('판매처·차수로 거르고, 번호 검색은 판매처 id 에 걸리지 않고, 작업 화면에 판매처 이름이 나온다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { manager, batches, workView } = wire(tx);
      const vendor = await manager.create({ name: `예시 ${randomUUID()}` }, tx);
      const batch = await batches.create({ vendorId: vendor.id, fileName: 'a.xlsx', totalCount: 1 }, randomUUID(), null, tx);
      const orderNo = `NO-${randomUUID()}`;
      const inBatch = await insertOrder(tx, {
        channelOrderId: `${vendor.id}:${orderNo}`,
        displayOrderNo: orderNo,
        manualVendorId: vendor.id,
        manualInputBatchId: batch.id,
      });
      const direct = await insertOrder(tx, { manualVendorId: vendor.id, displayOrderNo: 'D-1' });
      const found = async (filter: Parameters<typeof salesOrderListWhere>[1]) => {
        const rows = await tx
          .select({ id: wmsTables.salesOrders.id })
          .from(wmsTables.salesOrders)
          .where(salesOrderListWhere(tx, filter));

        return rows.map((row) => row.id).sort();
      };

      expect(await found({ manualVendorId: vendor.id })).toEqual([inBatch.id, direct.id].sort());
      expect(await found({ manualInputBatchId: batch.id })).toEqual([inBatch.id]);
      expect(await found({ keyword: orderNo, keywordType: 'orderNo' })).toEqual([inBatch.id]);
      expect(await found({ keyword: inBatch.channelOrderId, keywordType: 'orderNo' })).toEqual([inBatch.id]);
      expect(await found({ keyword: vendor.id, keywordType: 'orderNo' })).toEqual([]);

      const [order] = await workView.forOrders([inBatch.id], tx);

      expect(order.manualVendorName).toBe(vendor.name);
    });
  });
});
