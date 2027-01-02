import { randomUUID } from 'crypto';
import * as postgres from 'postgres';
import { drizzle } from 'drizzle-orm/postgres-js';
import { and, eq, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { Database, inRollbackTx, makeInboundReceiptKernel } from '../../inbound/services/__fixtures__/inbound-harness';
import { InventoryIdempotencyService } from '../../core/services/inventory-idempotency.service';
import { PurchaseOrderHeaderDeriver } from './purchase-order-header.deriver';
import { PurchaseOrderManager } from './purchase-order.manager';
import { PurchaseOrderReader } from './purchase-order.reader';
import { PurchaseOrderReceivingManager } from './purchase-order-receiving.manager';
import type { InspectPurchaseOrderDto } from '../dto/purchase-order/receiving.dto';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('PurchaseOrderReceivingManager.inspect (DB integration)', () => {
  jest.setTimeout(120_000);

  let client: postgres.Sql;
  let db: Database;
  const USER_ID = randomUUID();

  beforeAll(() => {
    client = postgres(DATABASE_URL as string, { max: 1 });
    db = drizzle(client, { schema: wmsSchema });
  });

  afterAll(async () => {
    await client.end();
  });

  function boundDbService(trx: DbTx): DbService<typeof wmsSchema> {
    return {
      db: trx,
      run: <T>(fn: (tx: DbTx) => Promise<T>, tx?: DbTx): Promise<T> => fn(tx ?? trx),
    } as unknown as DbService<typeof wmsSchema>;
  }

  function buildManagers(trx: DbTx) {
    const dbService = boundDbService(trx);
    const reader = new PurchaseOrderReader(dbService);
    const deriver = new PurchaseOrderHeaderDeriver();
    const recalc = jest.fn().mockResolvedValue([]);

    return {
      recalc,
      reader,
      poManager: new PurchaseOrderManager(dbService, reader, deriver, {
        recalculateAndPublishForSkus: jest.fn().mockResolvedValue([]),
      } as never),
      receiving: new PurchaseOrderReceivingManager(
        dbService,
        makeInboundReceiptKernel(db),
        new InventoryIdempotencyService(dbService),
        deriver,
        reader,
        { recalculateAndPublishForSkus: recalc } as never,
      ),
    };
  }

  interface Fixture {
    poId: string;
    warehouseId: string;
    warehouseName: string;
    skuIds: string[];
  }

  async function seedOrderedPo(trx: DbTx): Promise<Fixture> {
    const suffix = randomUUID().slice(0, 8);
    const warehouseName = `inspect-wh-${suffix}`;
    const [warehouse] = await trx.insert(wmsTables.warehouses).values({ name: warehouseName }).returning();
    const [supplier] = await trx
      .insert(wmsTables.suppliers)
      .values({ name: `inspect-supplier-${suffix}`, defaultWarehouseId: warehouse.id })
      .returning();
    const [holder] = await trx
      .insert(wmsTables.holders)
      .values({ name: `inspect-holder-${suffix}` })
      .returning();
    const skuIds: string[] = [];

    for (let index = 0; index < 2; index += 1) {
      const [sku] = await trx
        .insert(wmsTables.skus)
        .values({ name: `inspect-sku-${index}`, code: `INSPECT-${randomUUID().toUpperCase()}`, holderId: holder.id })
        .returning();
      skuIds.push(sku.id);
    }

    const [po] = await trx
      .insert(wmsTables.purchaseOrders)
      .values({
        type: 'domestic',
        supplierId: supplier.id,
        status: 'created',
        sourceWarehouseId: warehouse.id,
        destinationWarehouseId: warehouse.id,
        requiresTransfer: false,
      })
      .returning();
    await trx
      .insert(wmsTables.purchaseOrderLines)
      .values(skuIds.map((skuId) => ({ poId: po.id, skuId, quantity: 10 })));

    const { poManager } = buildManagers(trx);
    for (const skuId of skuIds) {
      await poManager.orderLine(po.id, skuId, { orderedQty: 10 }, USER_ID);
    }

    return { poId: po.id, warehouseId: warehouse.id, warehouseName, skuIds };
  }

  function inspectDto(fixture: Fixture, lines: InspectPurchaseOrderDto['lines']): InspectPurchaseOrderDto {
    return { idempotencyKey: randomUUID(), warehouseId: fixture.warehouseId, lines };
  }

  async function receivedQtyOf(trx: DbTx, poId: string, skuId: string): Promise<number> {
    const [row] = await trx
      .select({ receivedQty: wmsTables.purchaseOrderLines.receivedQty })
      .from(wmsTables.purchaseOrderLines)
      .where(and(eq(wmsTables.purchaseOrderLines.poId, poId), eq(wmsTables.purchaseOrderLines.skuId, skuId)));

    return row.receivedQty;
  }

  async function inspectionsOf(trx: DbTx, poId: string) {
    return trx
      .select()
      .from(wmsTables.purchaseOrderInspections)
      .where(eq(wmsTables.purchaseOrderInspections.poId, poId));
  }

  async function discrepanciesOf(trx: DbTx, inspectionId: string) {
    return trx
      .select({
        skuId: wmsTables.purchaseOrderInspectionDiscrepancies.skuId,
        kind: wmsTables.purchaseOrderInspectionDiscrepancies.kind,
        reason: wmsTables.purchaseOrderInspectionDiscrepancies.reason,
        quantity: wmsTables.purchaseOrderInspectionDiscrepancies.quantity,
      })
      .from(wmsTables.purchaseOrderInspectionDiscrepancies)
      .where(eq(wmsTables.purchaseOrderInspectionDiscrepancies.inspectionId, inspectionId));
  }

  it('맞는 품목은 받고, 부족한 품목은 센 만큼 받고 차이를 남긴다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);

      const result = await receiving.inspect(
        fixture.poId,
        inspectDto(fixture, [
          { skuId: fixture.skuIds[0], countedQty: 10 },
          { skuId: fixture.skuIds[1], countedQty: 7, reason: 'not_arrived' },
        ]),
        undefined,
        USER_ID,
      );

      expect(result.receiptId).toEqual(expect.any(String));
      expect(result.extraReceiptId).toBeNull();
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(10);
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[1])).toBe(7);
      expect(await discrepanciesOf(trx, result.inspectionId)).toEqual([
        { skuId: fixture.skuIds[1], kind: 'short', reason: 'not_arrived', quantity: 3 },
      ]);

      const [inspection] = await inspectionsOf(trx, fixture.poId);
      expect(inspection).toMatchObject({ inspectedBy: USER_ID, warehouseId: fixture.warehouseId });
    });
  });

  it('더 왔어요는 넘는 분을 발주 외로 입고존에 받아 적치 대기에 올린다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);

      const result = await receiving.inspect(
        fixture.poId,
        inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 13, reason: 'extra' }]),
      );

      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(10);
      expect(result.lines).toEqual([
        {
          skuId: fixture.skuIds[0],
          receivedQty: 10,
          extraQty: 3,
          discrepancy: { kind: 'over', reason: 'extra', quantity: 3 },
        },
      ]);

      const [extraReceipt] = await trx
        .select()
        .from(wmsTables.inboundReceipts)
        .where(eq(wmsTables.inboundReceipts.id, result.extraReceiptId as string));
      const [extraLine] = await trx
        .select({
          quantity: wmsTables.inboundReceiptLines.quantity,
          source: wmsTables.inboundReceiptLines.source,
          putaway: wmsTables.inboundReceiptLines.putawayFromOriginQty,
          originIsSystem: wmsTables.locations.isSystem,
        })
        .from(wmsTables.inboundReceiptLines)
        .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.inboundReceiptLines.originLocationId))
        .where(eq(wmsTables.inboundReceiptLines.receiptId, extraReceipt.id));

      expect(extraLine).toEqual({ quantity: 3, source: 'direct', putaway: 0, originIsSystem: true });
    });
  });

  it('다른 상품은 넘는 분을 입고하지 않고 차이만 남긴다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);

      const result = await receiving.inspect(
        fixture.poId,
        inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 12, reason: 'wrong_item' }]),
      );

      expect(result.extraReceiptId).toBeNull();
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(10);
      expect(await discrepanciesOf(trx, result.inspectionId)).toEqual([
        { skuId: fixture.skuIds[0], kind: 'over', reason: 'wrong_item', quantity: 2 },
      ]);
    });
  });

  it('전부 0개로 세면 입고 없이 검수와 차이만 남는다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);

      const result = await receiving.inspect(
        fixture.poId,
        inspectDto(fixture, [
          { skuId: fixture.skuIds[0], countedQty: 0, reason: 'later' },
          { skuId: fixture.skuIds[1], countedQty: 0, reason: 'damaged' },
        ]),
      );

      expect(result.receiptId).toBeNull();
      expect(await inspectionsOf(trx, fixture.poId)).toHaveLength(1);
      expect(await discrepanciesOf(trx, result.inspectionId)).toHaveLength(2);
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(0);
    });
  });

  it('같은 멱등 키로 다시 보내면 첫 결과를 돌려주고 두 번 받지 않는다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);
      const dto = inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 8, reason: 'later' }]);

      const first = await receiving.inspect(fixture.poId, dto);
      const second = await receiving.inspect(fixture.poId, dto);

      expect(second.inspectionId).toBe(first.inspectionId);
      expect(await inspectionsOf(trx, fixture.poId)).toHaveLength(1);
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(8);
    });
  });

  it('센 뒤 남은 수량이 줄어 차이가 생겼는데 사유가 없으면 아무것도 쓰지 않고 거절한다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);
      await receiving.receive(fixture.poId, {
        idempotencyKey: randomUUID(),
        warehouseId: fixture.warehouseId,
        lines: [{ skuId: fixture.skuIds[0], quantity: 4 }],
      });

      await expect(
        receiving.inspect(fixture.poId, inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 10 }])),
      ).rejects.toThrow(
        new BadRequestError(`남은 수량이 바뀌었거나 사유가 없어요. 다시 확인해 주세요: ${fixture.skuIds[0]}`),
      );
      expect(await inspectionsOf(trx, fixture.poId)).toHaveLength(0);
      expect(await receivedQtyOf(trx, fixture.poId, fixture.skuIds[0])).toBe(4);
    });
  });

  it('다른 창고에서 보내면 거절한다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);
      const [other] = await trx
        .insert(wmsTables.warehouses)
        .values({ name: `inspect-other-${randomUUID().slice(0, 8)}` })
        .returning();

      await expect(
        receiving.inspect(fixture.poId, {
          ...inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 10 }]),
          warehouseId: other.id,
        }),
      ).rejects.toThrow(new BadRequestError(`이 발주는 ${fixture.warehouseName}에서 받습니다`));
    });
  });

  it('취소된 발주는 거절한다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving, poManager } = buildManagers(trx);
      await poManager.cancelPurchaseOrder(fixture.poId, { reason: '운영 취소' }, USER_ID);

      await expect(
        receiving.inspect(fixture.poId, inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 10 }])),
      ).rejects.toThrow(new ConflictError('취소된 발주입니다'));
    });
  });

  it('멱등 키에 :extra 를 붙인 다른 검수도 재고가 제대로 오른다', async () => {
    await inRollbackTx(db, async (trx) => {
      const first = await seedOrderedPo(trx);
      const second = await seedOrderedPo(trx);
      const { receiving } = buildManagers(trx);
      const key = randomUUID();

      await receiving.inspect(first.poId, {
        ...inspectDto(first, [{ skuId: first.skuIds[0], countedQty: 12, reason: 'extra' }]),
        idempotencyKey: key,
      });
      await receiving.inspect(second.poId, {
        ...inspectDto(second, [{ skuId: second.skuIds[0], countedQty: 10 }]),
        idempotencyKey: `${key}:extra`,
      });

      const [ledger] = await trx
        .select({ qty: sql<number>`COALESCE(SUM(${wmsTables.stockLedgers.qty}), 0)::int` })
        .from(wmsTables.stockLedgers)
        .where(eq(wmsTables.stockLedgers.skuId, second.skuIds[0]));
      expect(ledger.qty).toBe(10);
    });
  });

  it('판매 가능 수량은 실제로 받은 품목만 다시 계산한다', async () => {
    await inRollbackTx(db, async (trx) => {
      const fixture = await seedOrderedPo(trx);
      const { receiving, recalc } = buildManagers(trx);

      await receiving.inspect(
        fixture.poId,
        inspectDto(fixture, [
          { skuId: fixture.skuIds[0], countedQty: 10 },
          { skuId: fixture.skuIds[1], countedQty: 0, reason: 'later' },
        ]),
      );

      expect(recalc.mock.calls.at(-1)?.[0]).toEqual([fixture.skuIds[0]]);
    });
  });

  describe('검수 차이 조회와 전달 표시', () => {
    it('검수 목록은 최신 먼저, 차이 없는 검수도 빈 목록으로 돌려준다', async () => {
      await inRollbackTx(db, async (trx) => {
        const fixture = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        const first = await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 10 }]),
        );
        await trx
          .update(wmsTables.purchaseOrderInspections)
          .set({ inspectedAt: new Date(Date.now() - 60_000) })
          .where(eq(wmsTables.purchaseOrderInspections.id, first.inspectionId));
        const second = await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: fixture.skuIds[1], countedQty: 7, reason: 'damaged' }]),
        );

        const inspections = await reader.findInspections(fixture.poId);

        expect(inspections.map((inspection) => inspection.id)).toEqual([second.inspectionId, first.inspectionId]);
        expect(inspections[0].discrepancies).toEqual([
          { skuId: fixture.skuIds[1], skuName: 'inspect-sku-1', kind: 'short', reason: 'damaged', quantity: 3 },
        ]);
        expect(inspections[1].discrepancies).toEqual([]);
      });
    });

    it('발주 상세와 목록에 차이 요약을 붙이고, 차이 있는 발주만 거를 수 있다', async () => {
      await inRollbackTx(db, async (trx) => {
        const withDiff = await seedOrderedPo(trx);
        const clean = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        await receiving.inspect(
          withDiff.poId,
          inspectDto(withDiff, [
            { skuId: withDiff.skuIds[0], countedQty: 7, reason: 'not_arrived' },
            { skuId: withDiff.skuIds[1], countedQty: 12, reason: 'extra' },
          ]),
        );
        await receiving.inspect(clean.poId, inspectDto(clean, [{ skuId: clean.skuIds[0], countedQty: 10 }]));

        expect((await reader.findById(withDiff.poId)).discrepancySummary).toMatchObject({
          inspectionCount: 1,
          discrepancyCount: 2,
          shortQty: 3,
          overQty: 2,
          unnotifiedCount: 1,
        });
        expect((await reader.findById(clean.poId)).discrepancySummary).toBeNull();

        const filtered = await reader.findMany(undefined, undefined, 500, 0, undefined, true);
        const ids = filtered.data.map((po) => po.id);
        expect(ids).toContain(withDiff.poId);
        expect(ids).not.toContain(clean.poId);
      });
    });

    it('나눠 검수하면 요약은 품목마다 그 품목을 마지막으로 센 검수의 차이만 본다', async () => {
      await inRollbackTx(db, async (trx) => {
        const fixture = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        const sku = fixture.skuIds[0];
        const backdate = (inspectionId: string, minutesAgo: number) =>
          trx
            .update(wmsTables.purchaseOrderInspections)
            .set({ inspectedAt: new Date(Date.now() - minutesAgo * 60_000) })
            .where(eq(wmsTables.purchaseOrderInspections.id, inspectionId));

        const first = await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: sku, countedQty: 6, reason: 'not_arrived' }]),
        );
        await backdate(first.inspectionId, 20);
        const second = await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: sku, countedQty: 2, reason: 'not_arrived' }]),
        );
        await backdate(second.inspectionId, 10);

        expect((await reader.findById(fixture.poId)).discrepancySummary).toMatchObject({
          inspectionCount: 2,
          discrepancyCount: 1,
          shortQty: 2,
          overQty: 0,
          current: [{ skuId: sku, kind: 'short', reason: 'not_arrived', quantity: 2 }],
        });

        await receiving.inspect(fixture.poId, inspectDto(fixture, [{ skuId: sku, countedQty: 2 }]));

        expect((await reader.findById(fixture.poId)).discrepancySummary).toMatchObject({
          inspectionCount: 2,
          discrepancyCount: 0,
          shortQty: 0,
          current: [],
        });
      });
    });

    it('다시 세어 해결한 차이는 받은 줄을 다른 창고로 옮겨도 다시 나오지 않는다', async () => {
      await inRollbackTx(db, async (trx) => {
        const fixture = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        const sku = fixture.skuIds[0];
        await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: sku, countedQty: 6, reason: 'not_arrived' }]),
        );
        const second = await receiving.inspect(fixture.poId, inspectDto(fixture, [{ skuId: sku, countedQty: 4 }]));
        const [line] = await trx
          .select({ id: wmsTables.inboundReceiptLines.id })
          .from(wmsTables.inboundReceiptLines)
          .where(eq(wmsTables.inboundReceiptLines.receiptId, second.receiptId ?? ''));
        const move = async () => {
          const [warehouse] = await trx
            .insert(wmsTables.warehouses)
            .values({ name: `inspect-to-${randomUUID().slice(0, 8)}` })
            .returning();
          await makeInboundReceiptKernel(db).moveLineWarehouse(
            { receiptLineId: line.id, toWarehouseId: warehouse.id, eventKey: randomUUID() },
            trx,
          );
        };
        const before = (await reader.findById(fixture.poId)).discrepancySummary;
        expect(before).toMatchObject({ discrepancyCount: 0, shortQty: 0, current: [] });

        await move();
        await move();

        expect((await reader.findById(fixture.poId)).discrepancySummary).toEqual(before);
        const inspections = await inspectionsOf(trx, fixture.poId);
        expect(inspections.find(({ id }) => id === second.inspectionId)?.receiptId).toBe(second.receiptId);
      });
    });

    it('검수 시각은 잠금을 잡고 저장한 순간이라, 뒤에 저장한 검수가 항상 더 늦다', async () => {
      await inRollbackTx(db, async (trx) => {
        const fixture = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        const sku = fixture.skuIds[0];
        await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: sku, countedQty: 6, reason: 'not_arrived' }]),
        );
        await receiving.inspect(fixture.poId, inspectDto(fixture, [{ skuId: sku, countedQty: 4 }]));

        const [later, earlier] = await reader.findInspections(fixture.poId);

        expect(later.inspectedAt.getTime()).toBeGreaterThan(earlier.inspectedAt.getTime());
        expect(later.discrepancies).toEqual([]);
        expect((await reader.findById(fixture.poId)).discrepancySummary).toMatchObject({ shortQty: 0, current: [] });
      });
    });

    it('목록은 이번 페이지와 함께 조건에 맞는 전체 건수를 준다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { receiving, reader } = buildManagers(trx);
        for (let index = 0; index < 3; index += 1) {
          const fixture = await seedOrderedPo(trx);
          await receiving.inspect(
            fixture.poId,
            inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 9, reason: 'damaged' }]),
          );
        }
        const all = await reader.findMany(undefined, undefined, 10_000, 0, undefined, true);

        const page = await reader.findMany(undefined, undefined, 1, 1, undefined, true);

        expect(page.data).toHaveLength(1);
        expect(page.total).toBe(all.data.length);
        expect(page.total).toBeGreaterThanOrEqual(3);
      });
    });

    it('전달함 표시는 두 번 눌러도 처음 사람·시각을 유지하고, 되돌리기는 여러 번 해도 된다', async () => {
      await inRollbackTx(db, async (trx) => {
        const fixture = await seedOrderedPo(trx);
        const { receiving, reader } = buildManagers(trx);
        const { inspectionId } = await receiving.inspect(
          fixture.poId,
          inspectDto(fixture, [{ skuId: fixture.skuIds[0], countedQty: 9, reason: 'later' }]),
        );
        const otherUser = randomUUID();

        const marked = await receiving.setSupplierNotified(inspectionId, true, USER_ID);
        const markedAgain = await receiving.setSupplierNotified(inspectionId, true, otherUser);

        expect(marked.supplierNotifiedBy).toBe(USER_ID);
        expect(markedAgain.supplierNotifiedBy).toBe(USER_ID);
        expect(markedAgain.supplierNotifiedAt).toEqual(marked.supplierNotifiedAt);
        expect((await reader.findById(fixture.poId)).discrepancySummary?.unnotifiedCount).toBe(0);

        await receiving.setSupplierNotified(inspectionId, false, USER_ID);
        const cleared = await receiving.setSupplierNotified(inspectionId, false, USER_ID);

        expect(cleared).toMatchObject({ supplierNotifiedAt: null, supplierNotifiedBy: null });
        expect((await reader.findById(fixture.poId)).discrepancySummary?.unnotifiedCount).toBe(1);
      });
    });

    it('없는 검수에 전달 표시를 하면 찾을 수 없다고 한다', async () => {
      await inRollbackTx(db, async (trx) => {
        const { receiving } = buildManagers(trx);
        const missing = randomUUID();

        await expect(receiving.setSupplierNotified(missing, true, USER_ID)).rejects.toThrow(
          new NotFoundError(`검수를 찾을 수 없습니다: ${missing}`),
        );
      });
    });
  });
});
