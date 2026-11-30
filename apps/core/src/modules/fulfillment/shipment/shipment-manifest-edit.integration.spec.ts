import { randomUUID } from 'crypto';
import { eq } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { inRollbackTx, makeDb, makeDbService } from '../services/__support__';
import { wireLogistics, Wired } from '../services/__support__/logistics-wiring';
import { boxLinesOf, seedOrderWithDraftBox } from '../draft-box/__support__/draft-box-fixtures';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { editShipmentManifest, ManifestEditDeps, ManifestWriter } from './shipment-manifest-edit';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

describeIfDb('editShipmentManifest', () => {
  const { sql, db } = makeDb(DATABASE_URL as string);
  afterAll(async () => {
    await sql.end({ timeout: 5 });
  });

  const S = wmsTables.shipments;
  const L = wmsTables.shipmentLines;

  function makeDeps() {
    const wired = wireLogistics(makeDbService(db));
    const recompute = jest.fn((id: string, tx: DbTx, at?: Date) => wired.shipmentReservations.recompute(id, tx, at));
    const deps: ManifestEditDeps = { invariant: new FulfillmentInvariantService(), reservations: { recompute } };
    return { deps, recompute, wired };
  }

  /** 줄 둘(A, B)이 든 draft 상자 하나. 예약까지 실제 서비스로 만든다(재고 0 이면 예약 없음). */
  async function box(tx: DbTx, wired: Wired, onHand?: number) {
    const fx = await seedOrderWithDraftBox(tx, wired, {
      lines: [
        { quantity: 2, qtyPerUnits: [1] },
        { quantity: 2, qtyPerUnits: [1] },
      ],
      onHand,
    });
    const lines = await boxLinesOf(tx, fx.shipmentId);
    return { shipmentId: fx.shipmentId, lineA: lines[0].id, lineB: lines[1].id, warehouseId: fx.warehouseId };
  }
  const shipment = async (tx: DbTx, id: string) => (await tx.select().from(S).where(eq(S.id, id)))[0];
  const line = async (tx: DbTx, id: string) => (await tx.select().from(L).where(eq(L.id, id)))[0];

  it('줄 수량을 바꾸면 그 상자 manifest +1 한 번, 줄 버전 +1, 예약 재계산', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      const l0 = await line(tx, b.lineA);
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        async (w) => {
          await w.setLineQty(b.lineA, b.shipmentId, 2);
          await w.setLineQty(b.lineA, b.shipmentId, 2);
        },
        tx,
      );
      expect((await shipment(tx, b.shipmentId)).manifestVersion).toBe(s0.manifestVersion + 1);
      expect((await line(tx, b.lineA)).lineVersion).toBe(l0.lineVersion + 2);
      expect(recompute).toHaveBeenCalledTimes(1);
      expect(recompute).toHaveBeenCalledWith(b.shipmentId, tx, undefined); // 편집 시각(at)을 주지 않은 편집
    });
  });

  it('줄을 새 상자로 옮기면 원본 +1, 새 상자 1, 둘 다 재계산', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      const newId = await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        async (w) => {
          const created = await w.createShipment({
            owner: { kind: 'warehouse', warehouseId: b.warehouseId },
            status: 'draft',
            shippingProfileId: null,
            recipientSnapshot: s0.recipientSnapshot,
            entrancePassword: null,
          });
          await w.moveLine(b.lineB, b.shipmentId, created.id);
          return created.id;
        },
        tx,
      );
      expect((await shipment(tx, b.shipmentId)).manifestVersion).toBe(s0.manifestVersion + 1);
      expect((await shipment(tx, newId)).manifestVersion).toBe(1);
      expect((await line(tx, b.lineB)).shipmentId).toBe(newId);
      expect(recompute.mock.calls.map((c) => c[0])).toEqual([b.shipmentId, newId]);
    });
  });

  async function profile(tx: DbTx) {
    const [row] = await tx
      .insert(wmsTables.deliveryProfiles)
      .values({ name: `it-${randomUUID().slice(0, 8)}`, sourceType: 'in_house' })
      .returning();
    return row.id;
  }
  async function setSkuProfile(tx: DbTx, lineId: string, profileId: string) {
    const skuId = (await line(tx, lineId)).skuId;
    await tx.update(wmsTables.skus).set({ deliveryProfileId: profileId }).where(eq(wmsTables.skus.id, skuId));
  }

  it('배송 프로필이 다른 줄을 새 상자로 옮기면 두 draft 상자의 프로필이 담긴 상품 것으로 맞춰진다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const [p1, p2] = [await profile(tx), await profile(tx)];
      await setSkuProfile(tx, b.lineA, p1);
      await setSkuProfile(tx, b.lineB, p2);
      await tx.update(S).set({ shippingProfileId: null }).where(eq(S.id, b.shipmentId));
      const s0 = await shipment(tx, b.shipmentId);
      const newId = await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        async (w) => {
          const created = await w.createShipment({
            owner: { kind: 'warehouse', warehouseId: b.warehouseId },
            status: 'draft',
            shippingProfileId: s0.shippingProfileId,
            recipientSnapshot: s0.recipientSnapshot,
            entrancePassword: null,
          });
          await w.moveLine(b.lineB, b.shipmentId, created.id);
          return created.id;
        },
        tx,
      );
      const source = await shipment(tx, b.shipmentId);
      expect(source.shippingProfileId).toBe(p1);
      expect(source.manifestVersion).toBe(s0.manifestVersion + 1);
      expect((await shipment(tx, newId)).shippingProfileId).toBe(p2);
    });
  });

  it('남은 줄의 프로필이 서로 다르거나 없으면 칸을 비우고, 줄이 그대로인 상자와 draft 가 아닌 상자는 건드리지 않는다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const untouched = await box(tx, wired);
      const [p1, p2] = [await profile(tx), await profile(tx)];
      await setSkuProfile(tx, b.lineA, p1);
      await setSkuProfile(tx, b.lineB, p2);
      await tx.update(S).set({ shippingProfileId: p1 }).where(eq(S.id, b.shipmentId));
      await tx.update(S).set({ shippingProfileId: p1 }).where(eq(S.id, untouched.shipmentId));
      const s0 = await shipment(tx, b.shipmentId);
      const tombstoneId = await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId, untouched.shipmentId], allow: ['draft'] },
        async (w) => {
          await w.setLineQty(b.lineA, b.shipmentId, 2);
          await w.reviseRecipient(untouched.shipmentId, { recipientName: 'New' });
          const created = await w.createShipment({
            owner: { kind: 'warehouse', warehouseId: b.warehouseId },
            status: 'canceled',
            shippingProfileId: null,
            recipientSnapshot: s0.recipientSnapshot,
            entrancePassword: null,
          });
          await w.addLine(created.id, {
            fulfillmentOrderItemId: (await line(tx, b.lineA)).fulfillmentOrderItemId,
            skuId: (await line(tx, b.lineA)).skuId,
            qty: 1,
          });
          return created.id;
        },
        tx,
      );
      expect((await shipment(tx, b.shipmentId)).shippingProfileId).toBeNull();
      expect((await shipment(tx, untouched.shipmentId)).shippingProfileId).toBe(p1);
      expect((await shipment(tx, tombstoneId)).shippingProfileId).toBeNull();
    });
  });

  it('비밀번호만 바꾸면 manifest 그대로, 재계산 없음', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        (w) => w.setEntrancePassword(b.shipmentId, '1234'),
        tx,
      );
      const s1 = await shipment(tx, b.shipmentId);
      expect(s1.entrancePassword).toBe('1234');
      expect(s1.manifestVersion).toBe(s0.manifestVersion);
      expect(recompute).not.toHaveBeenCalled();
    });
  });

  it('수령인을 바꾸면 manifest +1, 재계산 없음', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        (w) => w.reviseRecipient(b.shipmentId, { recipientName: 'New' }),
        tx,
      );
      const s1 = await shipment(tx, b.shipmentId);
      expect(s1.manifestVersion).toBe(s0.manifestVersion + 1);
      expect(s1.recipientSnapshot).toEqual({ recipientName: 'New' });
      expect(recompute).not.toHaveBeenCalled();
    });
  });

  it('allow 밖 상태면 body 전에 Error', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const body = jest.fn();
      await expect(
        editShipmentManifest(deps, { shipmentIds: [b.shipmentId], allow: ['planned'] }, body, tx),
      ).rejects.toThrow(/allowed planned/);
      expect(body).not.toHaveBeenCalled();
    });
  });

  it('활성 송장이 있으면 assertShipmentHasNoActiveWaybill 의 에러, body 안 돎', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      await tx.insert(wmsTables.waybills).values({
        shipmentId: b.shipmentId,
        source: 'manual',
        carrier: 'HANJIN',
        status: 'registered',
        trackingNo: `K2-${b.shipmentId}`,
        manifestVersion: s0.manifestVersion,
        recipientHash: 'h'.repeat(64),
      });
      const body = jest.fn();
      await expect(
        editShipmentManifest(deps, { shipmentIds: [b.shipmentId], allow: ['draft'] }, body, tx),
      ).rejects.toMatchObject({ response: { code: 'SHIPMENT_ACTIVE_INVOICE' } });
      expect(body).not.toHaveBeenCalled();
    });
  });

  it('edit 밖 상자에 쓰면 Error', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const other = await box(tx, wired);
      await expect(
        editShipmentManifest(
          deps,
          { shipmentIds: [b.shipmentId], allow: ['draft'] },
          (w) => w.setLineQty(other.lineA, other.shipmentId, 1),
          tx,
        ),
      ).rejects.toThrow(/outside this edit/);
    });
  });

  it('줄이 그 상자에 없으면 Error', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const other = await box(tx, wired);
      await expect(
        editShipmentManifest(
          deps,
          { shipmentIds: [b.shipmentId, other.shipmentId], allow: ['draft'] },
          (w) => w.setLineQty(other.lineA, b.shipmentId, 1),
          tx,
        ),
      ).rejects.toThrow(/is not in shipment/);
    });
  });

  it('채우는 순서는 잠근 상자의 항목이면 다른 상자의 같은 항목 줄도 고치고, manifest·재계산은 그대로다', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      // 예약 없는 상자 — 줄을 줄여도 끝맺음의 재계산이 «확정 예약 > 줄 수량»을 만나지 않는다(맞추기는 이 스펙 밖)
      const b = await box(tx, wired, 0);
      const s0 = await shipment(tx, b.shipmentId);
      const itemId = (await line(tx, b.lineA)).fulfillmentOrderItemId;
      // 같은 항목이 앞선 분할로 다른 상자에도 줄을 가진 상태 — 그 상자는 이 편집 밖이다
      const elsewhere = await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        async (w) => {
          const created = await w.createShipment({
            owner: { kind: 'warehouse', warehouseId: b.warehouseId },
            status: 'draft',
            shippingProfileId: null,
            recipientSnapshot: s0.recipientSnapshot,
            entrancePassword: null,
          });
          await w.setLineQty(b.lineA, b.shipmentId, 1);
          return (
            await w.addLine(created.id, {
              fulfillmentOrderItemId: itemId,
              skuId: (await line(tx, b.lineA)).skuId,
              qty: 1,
              fillOrder: 1,
            })
          ).id;
        },
        tx,
      );
      expect((await line(tx, elsewhere)).fillOrder).toBe(1);
      const s1 = await shipment(tx, b.shipmentId);
      recompute.mockClear();

      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        (w) =>
          w.setFillOrders(itemId, [
            { lineId: b.lineA, fillOrder: 1 },
            { lineId: elsewhere, fillOrder: 0 },
          ]),
        tx,
      );

      expect([(await line(tx, b.lineA)).fillOrder, (await line(tx, elsewhere)).fillOrder]).toEqual([1, 0]);
      expect((await shipment(tx, b.shipmentId)).manifestVersion).toBe(s1.manifestVersion);
      expect(recompute).not.toHaveBeenCalled();
    });
  });

  it('잠근 상자에 없는 항목이나 그 항목의 줄이 아닌 줄의 채우는 순서를 고치면 Error', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      const other = await box(tx, wired);
      const otherItem = (await line(tx, other.lineA)).fulfillmentOrderItemId;
      const ownItem = (await line(tx, b.lineA)).fulfillmentOrderItemId;
      await expect(
        editShipmentManifest(
          deps,
          { shipmentIds: [b.shipmentId], allow: ['draft'] },
          (w) => w.setFillOrders(otherItem, [{ lineId: other.lineA, fillOrder: 1 }]),
          tx,
        ),
      ).rejects.toThrow(/outside this edit/);
      await expect(
        editShipmentManifest(
          deps,
          { shipmentIds: [b.shipmentId], allow: ['draft'] },
          (w) => w.setFillOrders(ownItem, [{ lineId: b.lineB, fillOrder: 1 }]),
          tx,
        ),
      ).rejects.toThrow(/is not a line of item/);
    });
  });

  it('기존 상자에 setShippingProfile 만 쓰면 manifest +1, 재계산 없음', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        (w) => w.setShippingProfile(b.shipmentId, null),
        tx,
      );
      expect((await shipment(tx, b.shipmentId)).manifestVersion).toBe(s0.manifestVersion + 1);
      expect(recompute).not.toHaveBeenCalled();
    });
  });

  it('같은 상자에서 줄 수량과 수령인을 함께 바꿔도 manifest +1 한 번, 재계산 한 번', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, recompute, wired } = makeDeps();
      const b = await box(tx, wired);
      const s0 = await shipment(tx, b.shipmentId);
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        async (w) => {
          await w.setLineQty(b.lineA, b.shipmentId, 2);
          await w.reviseRecipient(b.shipmentId, { recipientName: 'New' });
        },
        tx,
      );
      expect((await shipment(tx, b.shipmentId)).manifestVersion).toBe(s0.manifestVersion + 1);
      expect(recompute).toHaveBeenCalledTimes(1);
    });
  });

  it('끝맺음 뒤에 writer 를 부르면 Error', async () => {
    await inRollbackTx(db, async (tx) => {
      const { deps, wired } = makeDeps();
      const b = await box(tx, wired);
      let leaked: ManifestWriter | undefined;
      await editShipmentManifest(
        deps,
        { shipmentIds: [b.shipmentId], allow: ['draft'] },
        (w) => {
          leaked = w;
          return Promise.resolve();
        },
        tx,
      );
      await expect(leaked?.setLineQty(b.lineA, b.shipmentId, 1)).rejects.toThrow(/after the edit was finalized/);
    });
  });
});
