import { randomUUID } from 'crypto';
import { BadRequestException, NotFoundException } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import * as postgres from 'postgres';
import { PostgresJsDatabase } from 'drizzle-orm/postgres-js';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import {
  inRollbackTx,
  makeDb,
  makeDbService,
  seedHolder,
  seedMatching,
  seedSalesOrder,
  seedSku,
  seedWarehouseWithZone,
  wireLogistics,
  Wired,
} from './__support__';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('V2 draft shipment partial reservation (DB integration)', () => {
  jest.setTimeout(120_000);
  let client: postgres.Sql;
  let db: PostgresJsDatabase<typeof wmsSchema>;
  let wired: Wired;

  beforeAll(() => {
    ({ sql: client, db } = makeDb(DATABASE_URL as string));
    wired = wireLogistics(makeDbService(db), 'v2');
  });

  afterAll(async () => {
    await client.end();
  });

  async function physicalOrder(tx: DbTx, options: { quantity: number; onHand: number; profileId?: string }) {
    const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
    const { holderId } = await seedHolder(tx);
    const { skuId } = await seedSku(tx, holderId);
    if (options.profileId) {
      await tx.update(wmsTables.skus).set({ deliveryProfileId: options.profileId }).where(eq(wmsTables.skus.id, skuId));
    }
    if (options.onHand > 0) {
      await tx.insert(wmsTables.stockLedgers).values({
        skuId,
        warehouseId,
        locationId,
        stockState: 'ON_HAND',
        qty: options.onHand,
      });
    }
    const variantId = randomUUID();
    const { salesOrderId } = await seedSalesOrder(tx, {
      lines: [{ variantId, quantity: options.quantity }],
    });
    await seedMatching(tx, { variantId, skuId });
    return { warehouseId, locationId, holderId, skuId, salesOrderId };
  }

  async function loadV2(tx: DbTx, salesOrderId: string) {
    const [fo] = await tx
      .select()
      .from(wmsTables.fulfillmentOrders)
      .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId));
    const [line] = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        shipmentId: wmsTables.shipmentLines.shipmentId,
        reservedQty: wmsTables.shipmentLines.reservedQty,
        createdAt: wmsTables.shipmentLines.createdAt,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fo.id));
    const [shipment] = await tx.select().from(wmsTables.shipments).where(eq(wmsTables.shipments.id, line.shipmentId));
    return { fo, line, shipment };
  }

  it('creates one Draft with all lines and reserves 6/10, then grows the same claim to 8 when settle sees more stock', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await physicalOrder(tx, { quantity: 10, onHand: 6 });
      await wired.fulfillments.create({ salesOrderId: fixture.salesOrderId, warehouseId: fixture.warehouseId }, tx);
      const first = await loadV2(tx, fixture.salesOrderId);
      expect(first.fo).toMatchObject({ status: 'partially_reserved', totalReservedQty: 6 });
      expect(first.shipment).toMatchObject({
        status: 'draft',
        openedForFulfillmentOrderId: null,
        reservationVersion: 2,
      });
      expect(first.line.reservedQty).toBe(6);

      const firstReservations = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, first.line.id));
      expect(firstReservations).toHaveLength(1);
      expect(firstReservations[0]).toMatchObject({
        targetType: 'SHIPMENT_LINE',
        targetId: first.line.id,
        fulfillmentOrderItemId: null,
        quantity: 6,
        status: 'confirmed',
      });
      // 상자를 열 때의 예약은 맞추기가 만든다 — 옛 대기 순번(requested_at)을 쓰지 않는다(순서는 `allocate` 가 발견 시각으로 정한다)
      expect(firstReservations[0].requestedAt).toBeNull();

      await tx
        .update(wmsTables.stockLedgers)
        .set({ qty: 8 })
        .where(
          and(
            eq(wmsTables.stockLedgers.skuId, fixture.skuId),
            eq(wmsTables.stockLedgers.warehouseId, fixture.warehouseId),
          ),
        );
      // 원장을 직접 고쳤다 — 원장 명령이 했을 맞추기를 그 (SKU, 창고)에 한 번 한다
      await wired.allocationSettler.settle(
        [{ skuId: fixture.skuId, warehouseId: fixture.warehouseId }],
        { kind: 'bulk', runId: 'it-grow' },
        tx,
      );

      const [after] = await tx
        .select()
        .from(wmsTables.stockReservations)
        .where(eq(wmsTables.stockReservations.shipmentLineId, first.line.id));
      expect(after.quantity).toBe(8);
      expect(after.requestedAt).toBeNull();
      expect((await loadV2(tx, fixture.salesOrderId)).shipment.reservationVersion).toBe(3);
    });
  });

  it('출고주문 상세의 예약 requestedAt 은 옛 순번이 아니라 판매주문의 발견 시각이다(응답 모양은 그대로)', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await physicalOrder(tx, { quantity: 2, onHand: 2 });
      const discoveredAt = new Date('2026-03-04T05:06:07.000Z');
      await tx
        .update(wmsTables.salesOrders)
        .set({ createdAt: discoveredAt })
        .where(eq(wmsTables.salesOrders.id, fixture.salesOrderId));
      await wired.fulfillments.create({ salesOrderId: fixture.salesOrderId, warehouseId: fixture.warehouseId }, tx);
      const { fo } = await loadV2(tx, fixture.salesOrderId);

      const detail = await wired.fulfillments.getOne(fo.id, tx);

      expect(detail?.reservations.map((reservation) => [reservation.quantity, reservation.requestedAt])).toEqual([
        [2, discoveredAt],
      ]);
    });
  });

  it('is idempotent for a duplicate order event and never creates a second Draft', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await physicalOrder(tx, { quantity: 2, onHand: 2 });
      const first = await wired.fulfillments.create(
        { salesOrderId: fixture.salesOrderId, warehouseId: fixture.warehouseId },
        tx,
      );
      const duplicate = await wired.fulfillments.create(
        { salesOrderId: fixture.salesOrderId, warehouseId: fixture.warehouseId },
        tx,
      );
      expect(duplicate?.id).toBe(first?.id);
      const [fo] = await tx
        .select({ id: wmsTables.fulfillmentOrders.id })
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.salesOrderId, fixture.salesOrderId));
      const lines = await tx
        .select({ shipmentId: wmsTables.shipmentLines.shipmentId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fo.id));
      expect(new Set(lines.map((line) => line.shipmentId)).size).toBe(1);
    });
  });

  it('rejects physical V2 demand without a warehouse before creating an FO', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await physicalOrder(tx, { quantity: 1, onHand: 1 });
      try {
        await wired.fulfillments.create({ salesOrderId: fixture.salesOrderId }, tx);
        throw new Error('expected V2 warehouse preflight to reject');
      } catch (error) {
        expect(error).toBeInstanceOf(BadRequestException);
        expect((error as BadRequestException).getResponse()).toMatchObject({
          code: 'V2_PHYSICAL_FULFILLMENT_REQUIRES_WAREHOUSE',
        });
      }
      const rows = await tx
        .select()
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.salesOrderId, fixture.salesOrderId));
      expect(rows).toHaveLength(0);
    });
  });

  it('keeps digital-only orders on the no-FO route', async () => {
    await inRollbackTx(db, async (tx) => {
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const variantId = randomUUID();
      const { salesOrderId, lineIds } = await seedSalesOrder(tx, { lines: [{ variantId, quantity: 1 }] });
      await tx
        .update(wmsTables.salesOrderLines)
        .set({ fulfillmentKind: 'digital', requiresShipping: false })
        .where(eq(wmsTables.salesOrderLines.id, lineIds[0]));
      await expect(wired.fulfillments.create({ salesOrderId, warehouseId }, tx)).resolves.toBeNull();
      // 창고 없이도 — 디지털만이면 창고 몫이 없어 사전 검사가 창고를 요구하지 않는다
      await expect(wired.fulfillments.create({ salesOrderId }, tx)).resolves.toBeNull();
      expect(
        await tx
          .select()
          .from(wmsTables.fulfillmentOrders)
          .where(eq(wmsTables.fulfillmentOrders.salesOrderId, salesOrderId)),
      ).toHaveLength(0);
    });
  });

  // 직배분(K3 PR4)은 입점사 상자로만 간다 — 창고 상자도 자사 재고 예약도 없음을 이 주문 범위에서 검증한다.
  async function expectOnlySupplierBox(tx: DbTx, fulfillmentOrderId: string, skuId: string, supplierId: string) {
    const boxes = await tx
      .selectDistinct({ warehouseId: wmsTables.shipments.warehouseId, supplierId: wmsTables.shipments.supplierId })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrderId));
    expect(boxes).toEqual([{ warehouseId: null, supplierId }]);
    const reservations = await tx
      .select({ id: wmsTables.stockReservations.id })
      .from(wmsTables.stockReservations)
      .where(eq(wmsTables.stockReservations.skuId, skuId));
    expect(reservations).toHaveLength(0);
  }

  it('routes drop_shipped SKU demand to a supplier box even when backlog input omits fulfillmentMode', async () => {
    await inRollbackTx(db, async (tx) => {
      const fixture = await physicalOrder(tx, { quantity: 2, onHand: 2 });
      await tx.update(wmsTables.skus).set({ stockType: 'drop_shipped' }).where(eq(wmsTables.skus.id, fixture.skuId));
      const [supplier] = await tx
        .insert(wmsTables.suppliers)
        .values({ name: `it-direct-${randomUUID().slice(0, 8)}`, isDirectDelivery: true })
        .returning();
      await tx.insert(wmsTables.skuSuppliers).values({ skuId: fixture.skuId, supplierId: supplier.id });

      const fo = await wired.fulfillments.create({ salesOrderId: fixture.salesOrderId }, tx);
      if (!fo) throw new Error('expected a fulfillment order');
      // drop_ship FO 모드는 contract(K3 PR 8)로 사라졌다(ADR-0050 §2) — 직배는 상자 주인으로 판별한다
      expect(fo).toMatchObject({ fulfillmentMode: 'in_house', warehouseId: null, status: 'ready' });
      // 이 주문 범위로 좁혀 단언한다 — 전역 0-count 는 커밋형 픽스처를 남기는 다른 통합 스펙과
      // 로컬 공유 DB 에서 병렬 실행될 때 간섭당한다(실측 플레이크).
      await expectOnlySupplierBox(tx, fo.id, fixture.skuId, supplier.id);
    });
  });

  it('keeps a mixed-profile initial shipment Draft with no selected profile', async () => {
    await inRollbackTx(db, async (tx) => {
      const [profileA, profileB] = await tx
        .insert(wmsTables.deliveryProfiles)
        .values([
          { name: `profile-a-${randomUUID()}`, sourceType: 'in_house' },
          { name: `profile-b-${randomUUID()}`, sourceType: 'in_house' },
        ])
        .returning();
      const { warehouseId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const firstSku = await seedSku(tx, holderId);
      const secondSku = await seedSku(tx, holderId);
      await tx
        .update(wmsTables.skus)
        .set({ deliveryProfileId: profileA.id })
        .where(eq(wmsTables.skus.id, firstSku.skuId));
      await tx
        .update(wmsTables.skus)
        .set({ deliveryProfileId: profileB.id })
        .where(eq(wmsTables.skus.id, secondSku.skuId));
      const firstVariant = randomUUID();
      const secondVariant = randomUUID();
      const { salesOrderId } = await seedSalesOrder(tx, {
        lines: [
          { variantId: firstVariant, quantity: 1 },
          { variantId: secondVariant, quantity: 1 },
        ],
      });
      await seedMatching(tx, { variantId: firstVariant, skuId: firstSku.skuId });
      await seedMatching(tx, { variantId: secondVariant, skuId: secondSku.skuId });

      await wired.fulfillments.create({ salesOrderId, warehouseId }, tx);
      const loaded = await loadV2(tx, salesOrderId);
      expect(loaded.shipment).toMatchObject({ status: 'draft', shippingProfileId: null });
    });
  });
  // 투영 맞추기 — 상자마다 따로(syncReservationProjection) 한 것과 한 번에(syncReservationProjections) 한 것이 같아야 한다
  describe('syncReservationProjections', () => {
    /** 한 벌: 상자 둘(줄 셋), 확정 예약 일부. 줄·출고주문 투영을 일부러 틀어 둔다. */
    async function seedSet(tx: DbTx) {
      const { warehouseId, locationId } = await seedWarehouseWithZone(tx);
      const { holderId } = await seedHolder(tx);
      const skuA = (await seedSku(tx, holderId)).skuId;
      const skuB = (await seedSku(tx, holderId)).skuId;
      for (const [skuId, qty] of [
        [skuA, 2],
        [skuB, 5],
      ] as const) {
        await tx.insert(wmsTables.stockLedgers).values({ skuId, warehouseId, locationId, stockState: 'ON_HAND', qty });
      }
      const variantA = randomUUID();
      const variantB = randomUUID();
      const first = await seedSalesOrder(tx, {
        lines: [
          { variantId: variantA, quantity: 3 },
          { variantId: variantB, quantity: 4 },
        ],
      });
      const second = await seedSalesOrder(tx, { lines: [{ variantId: variantA, quantity: 2 }] });
      await seedMatching(tx, { variantId: variantA, skuId: skuA });
      await seedMatching(tx, { variantId: variantB, skuId: skuB });
      await wired.fulfillments.create({ salesOrderId: first.salesOrderId, warehouseId }, tx);
      await wired.fulfillments.create({ salesOrderId: second.salesOrderId, warehouseId }, tx);
      const orderIds = [first.salesOrderId, second.salesOrderId];
      const fos = await tx
        .select({ id: wmsTables.fulfillmentOrders.id, salesOrderId: wmsTables.fulfillmentOrders.salesOrderId })
        .from(wmsTables.fulfillmentOrders)
        .where(inArray(wmsTables.fulfillmentOrders.salesOrderId, orderIds));
      const foIds = fos.map((fo) => fo.id);
      const lines = await tx
        .select({
          id: wmsTables.shipmentLines.id,
          shipmentId: wmsTables.shipmentLines.shipmentId,
          foId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
          foiId: wmsTables.shipmentLines.fulfillmentOrderItemId,
        })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(inArray(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, foIds));
      // 투영을 일부러 틀어 둔다
      await tx
        .update(wmsTables.shipmentLines)
        .set({ reservedQty: 0 })
        .where(
          inArray(
            wmsTables.shipmentLines.id,
            lines.map((l) => l.id),
          ),
        );
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ totalReservedQty: 0 })
        .where(inArray(wmsTables.fulfillmentOrders.id, foIds));
      return { foIds, lines, shipmentIds: [...new Set(lines.map((l) => l.shipmentId))] };
    }

    /** 투영 칼럼 값 묶음을 정렬해 두 벌을 견주게 한다(세트마다 id 가 달라 위치 키 없이 값만 견준다). */
    async function snapshot(tx: DbTx, set: Awaited<ReturnType<typeof seedSet>>) {
      const lineRows = await tx
        .select({ reservedQty: wmsTables.shipmentLines.reservedQty, qty: wmsTables.shipmentLines.qty })
        .from(wmsTables.shipmentLines)
        .where(
          inArray(
            wmsTables.shipmentLines.id,
            set.lines.map((l) => l.id),
          ),
        );
      const foRows = await tx
        .select({
          status: wmsTables.fulfillmentOrders.status,
          totalReservedQty: wmsTables.fulfillmentOrders.totalReservedQty,
        })
        .from(wmsTables.fulfillmentOrders)
        .where(inArray(wmsTables.fulfillmentOrders.id, set.foIds));
      const key = (r: object) => JSON.stringify(r);
      return { lines: lineRows.map(key).sort(), fos: foRows.map(key).sort() };
    }

    it('상자 둘을 한 번에 맞추면 상자마다 따로 맞춘 것과 줄 reserved_qty·출고주문 투영·반환 id 가 같다', async () => {
      await inRollbackTx(db, async (tx) => {
        const one = await seedSet(tx);
        const many = await seedSet(tx);
        expect(one.shipmentIds).toHaveLength(2);

        const foIdsOne = new Set<string>();
        for (const shipmentId of one.shipmentIds) {
          for (const id of await wired.shipmentReservations.syncReservationProjection(shipmentId, tx)) foIdsOne.add(id);
        }
        const returned = await wired.shipmentReservations.syncReservationProjections(
          [...many.shipmentIds].reverse(),
          tx,
        );

        expect(returned).toEqual([...many.foIds].sort());
        expect(returned).toHaveLength(foIdsOne.size);
        expect(await snapshot(tx, many)).toEqual(await snapshot(tx, one));
        // 0 으로 틀어 둔 줄이 실제로 채워졌다
        expect((await snapshot(tx, many)).lines.some((l) => !l.includes('"reservedQty":0'))).toBe(true);
      });
    });

    it('상자 하나라도 줄이 없으면 NotFoundException', async () => {
      await inRollbackTx(db, async (tx) => {
        const set = await seedSet(tx);
        await expect(
          wired.shipmentReservations.syncReservationProjections([set.shipmentIds[0], randomUUID()], tx),
        ).rejects.toBeInstanceOf(NotFoundException);
      });
    });
  });
});
