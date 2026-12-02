import { classifyOperationReason } from '../shipment/shipment-operation-reasons';
import { ConflictException, Injectable } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { and, asc, eq, gt, inArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { canonicalFulfillmentRequestHash } from '../services/fulfillment-command.service';
import { FulfillmentInvariantService } from '../services/fulfillment-invariant.service';
import { ShipmentReservationService } from '../services/shipment-reservation.service';
import { shrinkDraftLines } from '../services/draft-line-shrink';
import {
  completeShipmentOperation,
  createShipmentOperation,
  loadShipmentAggregate,
  lockShipmentAggregate,
  shipmentSnapshot,
  ShipmentAggregate,
  ShipmentLineRow,
  ShipmentManifestSnapshot,
  ShipmentOperationMember,
  ShipmentRow,
} from '../services/shipment-aggregate';
import { editShipmentManifest, lockedAggregateOf, ManifestWriter } from '../shipment/shipment-manifest-edit';
import { BoxTarget, diffBox } from './box-target';
import { warehouseIdOf } from '../shipment/shipment-owner';
import { StockAllocationSettler } from '../stock-allocation/allocation-settler';
import { tierForNewItem } from '../stock-allocation/new-item-tier';
import type { AllocationTier } from '../stock-allocation/allocate';

export interface AmendResult {
  changed: boolean;
  operationId: string | null;
  manifestVersion: number;
  tombstoneShipmentId: string | null;
}

interface NewItemAllocationState {
  allocationTier: AllocationTier;
  allocationExcludePreviousTier: AllocationTier | null;
  allocationExcludeReason: string | null;
  allocationExcludedAt: Date | null;
}

/**
 * 작성 중(draft) 박스를 목표 내용에 맞춘다(#1063 스펙 §6.3). 라인 구성 변경과 S2(주문 수정 전파)가 같은 실행부를 쓴다.
 * 줄어든 수량은 FO 항목 qty 를 줄인다 — canceledQty 는 고객 취소로 읽혀(출고 완료 판정·환불) 쓰면 안 된다.
 * 예약은 줄마다 잡거나 놓지 않는다 — 줄 쓰기가 다 끝난 뒤 바뀐 줄의 (창고, SKU)를 한 번 맞춘다(재고 배정 설계 §5).
 */
@Injectable()
export class DraftBoxAmender {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reservations: ShipmentReservationService,
    private readonly invariant: FulfillmentInvariantService,
    private readonly audit: AuditService,
    private readonly allocationSettler: StockAllocationSettler,
  ) {}

  async amend(
    shipmentId: string,
    target: BoxTarget,
    reason: string,
    actor: { id: string },
    tx?: DbTx,
  ): Promise<AmendResult> {
    return this.dbService.run(async (trx) => {
      const aggregate = await lockShipmentAggregate(trx, this.invariant, shipmentId);
      if (aggregate.shipment.status !== 'draft') {
        throw new ConflictException({
          code: 'BOX_NOT_DRAFT',
          message: `Shipment ${shipmentId} must be Draft to amend`,
        });
      }
      // 상태만 draft 이고 작업·보관·송장에 묶인 박스가 있다 — 분할과 같은 가드를 문이 건다.
      // manifestVersion +1 과 원본·묘비 예약 재계산은 문의 끝맺음이 한다.
      const edited = await editShipmentManifest(
        { invariant: this.invariant, reservations: this.reservations },
        { shipmentIds: [shipmentId], allow: ['draft'] },
        (writer, aggregates) =>
          this.amendLocked(trx, writer, lockedAggregateOf(aggregates, shipmentId), target, reason, actor),
        trx,
      );
      if (!edited.changed) {
        return {
          changed: false,
          operationId: null,
          manifestVersion: edited.manifestVersion,
          tombstoneShipmentId: null,
        };
      }
      const { operationId, before, tombstone } = edited;

      const afterAggregate = await loadShipmentAggregate(trx, shipmentId);
      const after = shipmentSnapshot(afterAggregate);
      const members: ShipmentOperationMember[] = [{ shipmentId, role: 'source', before, after }];
      if (tombstone) {
        members.push({
          shipmentId: tombstone.id,
          role: 'target',
          before: null,
          after: shipmentSnapshot(await loadShipmentAggregate(trx, tombstone.id)),
        });
      }
      await completeShipmentOperation(trx, operationId, members);
      await this.audit.logUserActionRequired(
        'shipment.amend',
        'fulfillment',
        `shipment.amend operation ${operationId}`,
        { userId: actor.id },
        { operationId, reason, shipmentId, target, before, after },
        trx,
      );
      return {
        changed: true,
        operationId,
        manifestVersion: afterAggregate.shipment.manifestVersion,
        tombstoneShipmentId: tombstone?.id ?? null,
      };
    }, tx);
  }

  /** 문 안의 본문 — 문이 새로 잠근 상자로 차이를 계산하고 쓰기 도구로 줄·프로필을 바꾼다. operation 마무리는 문 뒤. */
  private async amendLocked(
    trx: DbTx,
    writer: ManifestWriter,
    aggregate: ShipmentAggregate,
    target: BoxTarget,
    reason: string,
    actor: { id: string },
  ): Promise<
    | { changed: false; manifestVersion: number }
    | { changed: true; operationId: string; before: ShipmentManifestSnapshot; tombstone: ShipmentRow | null }
  > {
    const shipmentId = aggregate.shipment.id;
    const warehouseId = warehouseIdOf(aggregate.shipment);
    const diff = diffBox(
      aggregate.lines.map((line) => ({
        shipmentLineId: line.id,
        salesOrderLineId: line.salesOrderLineId,
        skuId: line.skuId,
        qty: line.qty,
      })),
      target,
    );
    const manifestVersion = aggregate.shipment.manifestVersion;
    if (diff.decreases.length === 0 && diff.increases.length === 0) {
      return { changed: false, manifestVersion };
    }
    const lineById = new Map(aggregate.lines.map((line) => [line.id, line]));
    const lineOf = (id: string): ShipmentLineRow => {
      const line = lineById.get(id);
      if (!line) throw new Error(`Shipment line ${id} is not in ${shipmentId}`);
      return line;
    };
    const totalAfter =
      aggregate.lines.reduce((total, line) => total + line.qty, 0) -
      diff.decreases.reduce((total, entry) => total + entry.qty, 0) +
      diff.increases.reduce((total, entry) => total + entry.qty, 0);
    // 박스를 비우는 것은 취소다(cancelOutstanding) — amend 로 흉내 내면 묘비·박스 상태 규칙이 갈린다
    if (totalAfter === 0) {
      throw new ConflictException({
        code: 'AMEND_WOULD_EMPTY_BOX',
        message: `Amend would empty shipment ${shipmentId}`,
      });
    }

    const before = shipmentSnapshot(aggregate);
    const operation = await createShipmentOperation(trx, {
      type: 'amend',
      actorId: actor.id,
      reason,
      reasonCode: classifyOperationReason('amend', { reasonCode: null, reason }),
      requestChannel: null,
      csCaseId: null,
      note: null,
      // manifestVersion 이 amend 마다 오르므로 박스·버전 쌍이 자연 키다
      idempotencyKey: `amend:${shipmentId}:${manifestVersion}`,
      requestHash: canonicalFulfillmentRequestHash({ shipmentId, manifestVersion, target }),
      before,
    });

    // 줄어듦 먼저, 늘림 나중 — 줄 쓰기가 다 끝난 뒤 한 번 맞춘다
    let tombstone: ShipmentRow | null = null;
    if (diff.decreases.length > 0) {
      ({ tombstone } = await shrinkDraftLines(writer, {
        shipment: aggregate.shipment,
        lines: diff.decreases.map((entry) => ({ line: lineOf(entry.shipmentLineId), qty: entry.qty })),
        actorId: actor.id,
        wholeShipment: false,
      }));
      const decreaseByItem = new Map<string, number>();
      for (const entry of diff.decreases) {
        const itemId = lineOf(entry.shipmentLineId).fulfillmentOrderItemId;
        decreaseByItem.set(itemId, (decreaseByItem.get(itemId) ?? 0) + entry.qty);
      }
      for (const [itemId, qty] of decreaseByItem) {
        await trx
          .update(wmsTables.fulfillmentOrderItems)
          .set({ qty: sql`${wmsTables.fulfillmentOrderItems.qty} - ${qty}`, updatedAt: new Date() })
          .where(eq(wmsTables.fulfillmentOrderItems.id, itemId));
      }
    }

    for (const entry of diff.increases) {
      if (entry.shipmentLineId) {
        const line = lineOf(entry.shipmentLineId);
        // (FO, 라인, SKU) 항목은 유일하지 않다 — 줄이 매달린 그 항목을 늘려야 불변식(항목 qty = 활성 줄 합)이 맞는다
        await this.growKnownItem(trx, line.fulfillmentOrderItemId, entry.qty);
        await writer.setLineQty(line.id, shipmentId, line.qty + entry.qty);
      } else {
        const fulfillmentOrderId = this.fulfillmentOrderOfLine(aggregate, entry.salesOrderLineId);
        // 같은 판매 줄의 줄이 이번에 줄어들며 새 SKU 가 생기면 그 항목을 «대신»한다(SKU 교체) — 그 순위를 물려받는다
        const replacedItemIds = diff.decreases
          .map((decrease) => lineOf(decrease.shipmentLineId))
          .filter((line) => line.salesOrderLineId === entry.salesOrderLineId)
          .map((line) => line.fulfillmentOrderItemId);
        const itemId = await this.growItem(trx, fulfillmentOrderId, entry.salesOrderLineId, entry.skuId, entry.qty, {
          replacedItemIds,
        });
        await writer.addLine(shipmentId, {
          fulfillmentOrderItemId: itemId,
          skuId: entry.skuId,
          qty: entry.qty,
        });
      }
    }

    for (const fulfillmentOrderId of aggregate.fulfillmentOrderIds) {
      await this.recomputeTotals(trx, fulfillmentOrderId);
    }

    // 줄 쓰기가 다 끝난 뒤, 문의 끝맺음 «전»에 한 번 맞춘다 — 줄인 줄의 확정 예약이 줄 수량을 넘는 채로 끝맺음의
    // 재계산(불변식: 확정 ≤ 줄 수량)을 만나면 안 된다. 묘비로 옮긴 줄의 예약은 떠돌이로 풀리고, 늘린 줄·새 줄은 발견 순에 따라 받는다.
    // 재고가 모자라면 가능한 만큼만 받는다 — FO 생성과 같이 거절하지 않고 박스는 draft 로 남는다(스펙 §7.3)
    const skuIds = new Set([
      ...diff.decreases.map((entry) => lineOf(entry.shipmentLineId).skuId),
      ...diff.increases.map((entry) => entry.skuId),
    ]);
    await this.allocationSettler.settle(
      [...skuIds].map((skuId) => ({ warehouseId, skuId })),
      { kind: 'shipment', operation: 'amend', shipmentId },
      trx,
    );
    return { changed: true, operationId: operation.id, before, tombstone };
  }

  /** 목표의 라인은 이 박스에 이미 줄이 있어야 한다 — 박스에 없던 라인을 들이는 것(합류)은 S1/S2 의 일이다. */
  private fulfillmentOrderOfLine(aggregate: ShipmentAggregate, salesOrderLineId: string): string {
    const line = aggregate.lines.find((candidate) => candidate.salesOrderLineId === salesOrderLineId);
    if (!line) throw new Error(`Line ${salesOrderLineId} has no rows in shipment ${aggregate.shipment.id}`);
    return line.fulfillmentOrderId;
  }

  private async growKnownItem(trx: DbTx, fulfillmentOrderItemId: string, qty: number): Promise<void> {
    const items = wmsTables.fulfillmentOrderItems;
    await trx
      .update(items)
      .set({ qty: sql`${items.qty} + ${qty}`, updatedAt: new Date() })
      .where(eq(items.id, fulfillmentOrderItemId));
  }

  /**
   * (FO, 라인, SKU) 항목의 수요를 늘린다. 없으면 같은 라인의 항목을 본떠 만든다 — qty 0 으로 대체됐던 항목도 되살린다.
   * 새로 만드는 항목과 되살리는 항목(qty − 취소 = 0)의 순위는 `tierForNewItem` 이 정한다(재고 배정 설계 §3).
   * 죽어 있던 동안 순위 명령은 그 항목을 건너뛰었다(살아 있는 항목만 고친다) — 옛 순위를 그대로 두면 보류한 주문이
   * SKU 를 되돌리는 순간 조용히 재고를 잡는다. 살아 있는 항목을 늘릴 때는 순위를 건드리지 않는다.
   */
  private async growItem(
    trx: DbTx,
    fulfillmentOrderId: string,
    salesOrderLineId: string,
    skuId: string,
    qty: number,
    lineage: { replacedItemIds: readonly string[] },
  ): Promise<string> {
    const items = wmsTables.fulfillmentOrderItems;
    const sameLine = and(
      eq(items.fulfillmentOrderId, fulfillmentOrderId),
      eq(items.salesOrderLineId, salesOrderLineId),
    );
    const [existing] = await trx
      .select({ id: items.id, qty: items.qty, canceledQty: items.canceledQty })
      .from(items)
      .where(and(sameLine, eq(items.skuId, skuId)))
      .orderBy(asc(items.id))
      .limit(1);
    if (existing && existing.qty - existing.canceledQty > 0) {
      await this.growKnownItem(trx, existing.id, qty);
      return existing.id;
    }
    if (existing) {
      // 되살린다 — 자신은 죽어 있어 형제 규칙에 끼지 않는다
      const allocation = await this.allocationOfNewItem(trx, fulfillmentOrderId, lineage.replacedItemIds);
      await trx
        .update(items)
        .set({
          qty: sql`${items.qty} + ${qty}`,
          allocationTier: allocation.allocationTier,
          allocationExcludePreviousTier: allocation.allocationExcludePreviousTier,
          allocationExcludeReason: allocation.allocationExcludeReason,
          allocationExcludedAt: allocation.allocationExcludedAt,
          updatedAt: new Date(),
        })
        .where(eq(items.id, existing.id));
      return existing.id;
    }
    const [template] = await trx
      .select({ salesOrderId: items.salesOrderId, variantId: items.variantId })
      .from(items)
      .where(sameLine)
      .orderBy(asc(items.id))
      .limit(1);
    if (!template) throw new Error(`No fulfillment item to copy for line ${salesOrderLineId}`);
    const allocation = await this.allocationOfNewItem(trx, fulfillmentOrderId, lineage.replacedItemIds);
    const [inserted] = await trx
      .insert(items)
      .values({
        fulfillmentOrderId,
        salesOrderId: template.salesOrderId,
        salesOrderLineId,
        variantId: template.variantId,
        skuId,
        qty,
        status: 'pending',
        ...allocation,
      })
      .returning({ id: items.id });
    return inserted.id;
  }

  /**
   * 새 항목의 순위와 배정 제외 표지 — 대체 항목의 값을 우선하고, 없으면 살아 있는 형제를 본다.
   * 제외 표지의 이전 순위·사유·시각을 하나로 정할 수 없으면 409로 막아 보류 항목이 조용히 재고를 잡거나
   * 표지가 없는 새 항목 때문에 해제가 막히는 일을 피한다.
   */
  private async allocationOfNewItem(
    trx: DbTx,
    fulfillmentOrderId: string,
    replacedItemIds: readonly string[],
  ): Promise<NewItemAllocationState> {
    const items = wmsTables.fulfillmentOrderItems;
    const allocationColumns = {
      tier: items.allocationTier,
      previousTier: items.allocationExcludePreviousTier,
      reason: items.allocationExcludeReason,
      excludedAt: items.allocationExcludedAt,
    };
    const replaced =
      replacedItemIds.length === 0
        ? []
        : await trx
            .select(allocationColumns)
            .from(items)
            .where(inArray(items.id, [...replacedItemIds]));
    const [first, ...rest] = replaced.map((row) => row.tier);
    const replaces = first !== undefined && rest.every((tier) => tier === first) ? first : undefined;
    const siblings = await trx
      .select(allocationColumns)
      .from(items)
      .where(and(eq(items.fulfillmentOrderId, fulfillmentOrderId), gt(sql`${items.qty} - ${items.canceledQty}`, 0)));
    const allocationTier = tierForNewItem({ replaces, siblings: siblings.map((row) => row.tier) });
    const sources = replacedItemIds.length > 0 ? replaced : siblings;
    const excluded = sources.filter((row) => row.previousTier !== null);

    if (excluded.length === 0) {
      return {
        allocationTier,
        allocationExcludePreviousTier: null,
        allocationExcludeReason: null,
        allocationExcludedAt: null,
      };
    }

    const [source] = excluded;
    if (
      allocationTier !== 'hold' ||
      excluded.length !== sources.length ||
      sources.some(
        (row) =>
          row.previousTier !== source.previousTier ||
          row.reason !== source.reason ||
          row.excludedAt?.getTime() !== source.excludedAt?.getTime(),
      )
    ) {
      throw new ConflictException({
        code: 'ALLOCATION_EXCLUSION_LINEAGE_AMBIGUOUS',
        message: '배정 제외 항목의 이전 순위를 하나로 정할 수 없습니다',
      });
    }

    return {
      allocationTier,
      allocationExcludePreviousTier: source.previousTier,
      allocationExcludeReason: source.reason,
      allocationExcludedAt: source.excludedAt,
    };
  }

  private async recomputeTotals(trx: DbTx, fulfillmentOrderId: string): Promise<void> {
    const items = wmsTables.fulfillmentOrderItems;
    const [totals] = await trx
      .select({
        // qty 0 항목(대체됨)은 품목 수에 세지 않는다
        totalItems: sql<number>`count(*) filter (where ${items.qty} > 0)::int`,
        totalQty: sql<number>`coalesce(sum(${items.qty}), 0)::int`,
      })
      .from(items)
      .where(eq(items.fulfillmentOrderId, fulfillmentOrderId));
    await trx
      .update(wmsTables.fulfillmentOrders)
      .set({ totalItems: totals.totalItems, totalQty: totals.totalQty, updatedAt: new Date() })
      .where(eq(wmsTables.fulfillmentOrders.id, fulfillmentOrderId));
  }
}
