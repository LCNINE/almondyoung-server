import type { PgUpdateSetSource } from 'drizzle-orm/pg-core';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import {
  assertShipmentHasNoActiveWaybill,
  assertShipmentHasNoCustodyOrActiveWork,
  lockShipmentAggregates,
  ShipmentAggregate,
  ShipmentRow,
} from '../services/shipment-aggregate';
import type { ShipmentReservationService } from '../services/shipment-reservation.service';
import { compatibleShippingProfileId } from '../services/shipping-profile';
import {
  insertShipment,
  insertShipmentLine,
  NewShipment,
  NewShipmentLine,
  ShipmentLineRecord,
} from './shipment-lifecycle';

export interface ManifestEditDeps {
  invariant: FulfillmentInvariantService;
  reservations: Pick<ShipmentReservationService, 'recompute'>;
}

export type EditableStatus = 'draft' | 'planned' | 'recovery_required';

export interface ManifestEdit {
  /** 이 문에서 구성이 바뀔 수 있는 기존 상자 */
  shipmentIds: readonly string[];
  /** 어기면 내부 Error — 호출자가 먼저 자기 코드로 검사한다 */
  allow: readonly EditableStatus[];
  /** 이 편집이 찍는 last_updated — 한 명령의 쓰기를 같은 시각으로 묶을 때(직배 시트 적용). 기본 new Date() */
  at?: Date;
}

/** 문이 넘긴 잠긴 상자들은 id 정렬 순이다 — 순서가 아니라 id 로 찾는다 */
export function lockedAggregateOf(aggregates: readonly ShipmentAggregate[], shipmentId: string): ShipmentAggregate {
  const aggregate = aggregates.find((candidate) => candidate.shipment.id === shipmentId);
  if (!aggregate) throw new Error(`Shipment ${shipmentId} was not locked by editShipmentManifest`);
  return aggregate;
}

export interface ManifestWriter {
  createShipment(box: NewShipment): Promise<ShipmentRow>;
  addLine(shipmentId: string, line: NewShipmentLine): Promise<ShipmentLineRecord>;
  moveLine(lineId: string, fromShipmentId: string, toShipmentId: string): Promise<void>;
  setLineQty(lineId: string, shipmentId: string, qty: number): Promise<void>;
  /**
   * 한 항목의 줄들의 채우는 순서를 고친다(분할). 그 항목의 줄은 이 문이 잠근 상자 묶음 안에 있다 — 문이 잠근 상자의 줄에 달린 항목만 받는다.
   * 다른 상자의 줄도 고칠 수 있다(같은 항목이 앞선 분할로 여러 상자에 있다). 송장 내용이 아니라 버전·재계산을 올리지 않는다.
   */
  setFillOrders(
    fulfillmentOrderItemId: string,
    orders: readonly { lineId: string; fillOrder: number }[],
  ): Promise<void>;
  reviseRecipient(shipmentId: string, recipientSnapshot: unknown): Promise<void>;
  setEntrancePassword(shipmentId: string, entrancePassword: string): Promise<void>;
  setShippingProfile(shipmentId: string, shippingProfileId: string | null): Promise<void>;
}

/**
 * 상자 구성(줄·수령인·송장 프로필)을 바꾸는 유일한 문. 잠금 → 상태·보관·활성 송장 가드 → body → 끝맺음.
 * 끝맺음이 «기존 상자당 manifest_version 한 번 +1» 과 «줄이 바뀐 상자 예약 재계산» 을 보장하므로 호출자는 잊을 수 없다.
 * 비밀번호만 바뀐 상자는 송장 내용이 아니므로 올리지 않는다.
 */
export async function editShipmentManifest<T>(
  deps: ManifestEditDeps,
  edit: ManifestEdit,
  body: (writer: ManifestWriter, aggregates: ShipmentAggregate[]) => Promise<T>,
  tx: DbTx,
): Promise<T> {
  const existingIds = [...new Set(edit.shipmentIds)];
  const aggregates = await lockShipmentAggregates(
    tx,
    deps.invariant,
    existingIds,
    () => new Error('Shipment component changed while acquiring locks in editShipmentManifest'),
  );
  const byId = new Map(aggregates.map((a) => [a.shipment.id, a]));
  const ordered: ShipmentAggregate[] = [];
  for (const id of existingIds) {
    const aggregate = byId.get(id);
    if (!aggregate) throw new Error(`editShipmentManifest: shipment ${id} was not locked`);
    ordered.push(aggregate);
  }
  for (const aggregate of ordered) {
    const status = aggregate.shipment.status;
    if (!edit.allow.some((allowed) => allowed === status)) {
      throw new Error(
        `editShipmentManifest: shipment ${aggregate.shipment.id} is ${status}, allowed ${edit.allow.join('|')}`,
      );
    }
  }
  for (const aggregate of ordered) {
    await assertShipmentHasNoCustodyOrActiveWork(tx, aggregate);
    await assertShipmentHasNoActiveWaybill(tx, aggregate.shipment.id);
  }

  const existing = new Set(existingIds);
  // 잠금(lockShipmentAggregates → 불변식의 연결 묶음 잠금)이 이 항목들과 그 항목의 모든 상자 줄을 쥐고 있다
  const lockedItemIds = new Set(
    aggregates.flatMap((aggregate) => aggregate.lines.map((line) => line.fulfillmentOrderItemId)),
  );
  const created: string[] = [];
  const lineChanged = new Set<string>();
  const labelChanged = new Set<string>();
  const S = wmsTables.shipments;
  const L = wmsTables.shipmentLines;

  // 끝맺음 뒤에 writer 를 부르면 버전·재계산이 이미 지나가 구성이 조용히 어긋난다 — 거절한다.
  let closed = false;
  const assertOpen = (): void => {
    if (closed) throw new Error('editShipmentManifest: writer used after the edit was finalized');
  };
  const assertTarget = (shipmentId: string): void => {
    assertOpen();
    if (!existing.has(shipmentId) && !created.includes(shipmentId)) {
      throw new Error(`editShipmentManifest: shipment ${shipmentId} is outside this edit`);
    }
  };
  const updateShipment = async (shipmentId: string, set: PgUpdateSetSource<typeof S>): Promise<void> => {
    const rows = await tx.update(S).set(set).where(eq(S.id, shipmentId)).returning({ id: S.id });
    if (rows.length !== 1)
      throw new Error(`editShipmentManifest: shipment ${shipmentId} update matched ${rows.length} rows`);
  };

  const writer: ManifestWriter = {
    async createShipment(box) {
      assertOpen();
      const row = await insertShipment(tx, box);
      created.push(row.id);
      return row;
    },
    async addLine(shipmentId, line) {
      assertTarget(shipmentId);
      const row = await insertShipmentLine(tx, shipmentId, line);
      lineChanged.add(shipmentId);
      return row;
    },
    async moveLine(lineId, fromShipmentId, toShipmentId) {
      assertTarget(fromShipmentId);
      assertTarget(toShipmentId);
      const rows = await tx
        .update(L)
        .set({ shipmentId: toShipmentId, lineVersion: sql`${L.lineVersion} + 1` })
        .where(and(eq(L.id, lineId), eq(L.shipmentId, fromShipmentId)))
        .returning({ id: L.id });
      if (rows.length !== 1)
        throw new Error(`editShipmentManifest: line ${lineId} is not in shipment ${fromShipmentId}`);
      lineChanged.add(fromShipmentId);
      lineChanged.add(toShipmentId);
    },
    async setLineQty(lineId, shipmentId, qty) {
      assertTarget(shipmentId);
      // reserved_qty 는 확정 예약 합의 투영이다. 줄 수량을 줄이는 순간 투영이 수량을 넘으면 CHECK(reserved ≤ qty)가 막으므로
      // 수량 안으로 깎아 둔다 — 참값은 예약을 맞춘 뒤 끝맺음의 재계산(recompute)이 다시 쓴다
      const rows = await tx
        .update(L)
        .set({
          qty,
          reservedQty: sql`LEAST(${L.reservedQty}, ${qty})`,
          lineVersion: sql`${L.lineVersion} + 1`,
        })
        .where(and(eq(L.id, lineId), eq(L.shipmentId, shipmentId)))
        .returning({ id: L.id });
      if (rows.length !== 1) throw new Error(`editShipmentManifest: line ${lineId} is not in shipment ${shipmentId}`);
      lineChanged.add(shipmentId);
    },
    async setFillOrders(fulfillmentOrderItemId, orders) {
      assertOpen();
      if (!lockedItemIds.has(fulfillmentOrderItemId)) {
        throw new Error(`editShipmentManifest: item ${fulfillmentOrderItemId} is outside this edit`);
      }
      for (const { lineId, fillOrder } of orders) {
        const rows = await tx
          .update(L)
          .set({ fillOrder })
          .where(and(eq(L.id, lineId), eq(L.fulfillmentOrderItemId, fulfillmentOrderItemId)))
          .returning({ id: L.id });
        if (rows.length !== 1) {
          throw new Error(`editShipmentManifest: line ${lineId} is not a line of item ${fulfillmentOrderItemId}`);
        }
      }
    },
    async reviseRecipient(shipmentId, recipientSnapshot) {
      assertTarget(shipmentId);
      await updateShipment(shipmentId, { recipientSnapshot });
      labelChanged.add(shipmentId);
    },
    async setEntrancePassword(shipmentId, entrancePassword) {
      assertTarget(shipmentId);
      // 비밀번호만 바뀐 상자는 끝맺음이 손대지 않으므로 last_updated 는 여기서 찍는다(수령인 정정의 옛 동작 보존)
      await updateShipment(shipmentId, { entrancePassword, lastUpdated: edit.at ?? new Date() });
    },
    async setShippingProfile(shipmentId, shippingProfileId) {
      assertTarget(shipmentId);
      await updateShipment(shipmentId, { shippingProfileId });
      labelChanged.add(shipmentId);
    },
  };

  const result = await body(writer, aggregates);
  closed = true;

  // 줄이 바뀐 draft 창고 상자는 담긴 상품의 배송 프로필로 칸을 맞춘다(모두 같으면 그 값, 아니면 비움).
  // 확정된 상자의 프로필은 확정이 정한 값이라 건드리지 않는다.
  const resynced = await syncDraftShippingProfiles(
    tx,
    [...existingIds, ...created].filter((id) => lineChanged.has(id)),
  );
  for (const id of resynced) labelChanged.add(id);

  const now = edit.at ?? new Date();
  for (const id of existingIds) {
    if (!lineChanged.has(id) && !labelChanged.has(id)) continue;
    await updateShipment(id, { manifestVersion: sql`${S.manifestVersion} + 1`, lastUpdated: now });
  }
  for (const id of [...existingIds, ...created]) {
    if (lineChanged.has(id)) await deps.reservations.recompute(id, tx, edit.at);
  }
  return result;
}

/** 바꾼 상자 id 를 돌려준다. */
async function syncDraftShippingProfiles(tx: DbTx, shipmentIds: readonly string[]): Promise<string[]> {
  if (shipmentIds.length === 0) return [];
  const S = wmsTables.shipments;
  const L = wmsTables.shipmentLines;
  const boxes = await tx
    .select({ id: S.id, status: S.status, warehouseId: S.warehouseId, shippingProfileId: S.shippingProfileId })
    .from(S)
    .where(inArray(S.id, [...shipmentIds]));
  const drafts = boxes.filter((box) => box.status === 'draft' && box.warehouseId !== null);
  if (drafts.length === 0) return [];

  const lines = await tx
    .select({ shipmentId: L.shipmentId, profileId: wmsTables.skus.deliveryProfileId })
    .from(L)
    .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, L.skuId))
    .where(
      inArray(
        L.shipmentId,
        drafts.map((box) => box.id),
      ),
    );

  const changed: string[] = [];
  for (const box of drafts) {
    const profileId = compatibleShippingProfileId(
      lines.filter((line) => line.shipmentId === box.id).map((line) => line.profileId),
    );
    if (profileId === box.shippingProfileId) continue;
    await tx.update(S).set({ shippingProfileId: profileId }).where(eq(S.id, box.id));
    changed.push(box.id);
  }
  return changed;
}
