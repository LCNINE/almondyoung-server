import { ConflictException, Injectable, NotFoundException } from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { and, asc, desc, eq, gt, inArray, ne, notInArray, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { WaybillLabelStateReader } from '../waybill/waybill-label-state.reader';
import type { LabelItemChange, LabelState } from '../waybill/label/label-print-policy';
import { LINE_ATTRIBUTED_CUSTODY_TYPES } from '../services/line-attributed-custody';
import { loadWithdrawalRemovals, WithdrawalRemoval } from '../services/withdrawal-removals.query';
import { WAYBILL_TERMINAL_STATUSES } from '../waybill/waybill.constants';
import { maskName, maskRecipientAddress, maskRecipientPhone, readRecipientName } from './recipient-snapshot';
import { warehouseIdOf } from '../shipment/shipment-owner';
import { labelLocationCode } from '../waybill/label/label-items';
import { cancellationVoidKey, withdrawalVoidKey } from '../services/waybill-void-keys';
import { loadPendingCancellations, PendingCancellationLine } from './pending-cancellations';
import { loadSplitShares } from '../services/consolidation-shipment-reads';
import type { ShipmentSplitShareDto } from '../dto/consolidation.dto';
import { readSkuImageFileIds } from '../../inventory/sku-catalog/services/sku-image-files';

// 보충 대기·배치 오케스트레이터·스펙이 이 경로로 가져다 쓴다 — 정본을 옮긴 뒤에도 그대로 둔다
export { maskName, readRecipientName } from './recipient-snapshot';

export interface ShipmentByWaybillAllocation {
  sourceLocationId: string;
  locationCode: string;
  qty: number;
  /** 이 (줄, 위치)에 귀속된 집은 수량 — 결품 보고가 «안 집은 몫 = qty − pickedQty» 로 검증하는 바로 그 값. 세션 없으면 0 */
  pickedQty: number;
}

export interface ShipmentByWaybillLine {
  shipmentLineId: string;
  skuId: string;
  skuCode: string;
  skuName: string;
  /** 이 SKU 에 등록된 바코드 — 기기가 찍은 바코드가 어느 줄인지 응답 없이도 알아보게(이름 표시용) */
  barcodes: string[];
  imageFileIds: string[];
  qty: number;
  pickedQty: number;
  inspectedQty: number;
  lineVersion: number;
  /** 송장 순서(로케이션 코드 순). 시작 안 된 배치·작업 항목 없음이면 [] */
  allocations: ShipmentByWaybillAllocation[];
}

export interface ShortPickContext {
  workItemLeaseVersion: number;
  sessionId: string;
  sessionVersion: number;
  manifestVersion: number;
}

export interface ShipmentByWaybillResult {
  warehouseId: string;
  shipmentId: string;
  trackingNo: string;
  carrier: string;
  waybillStatus: string;
  shipmentStatus: string;
  /** recovery_required 의 사유(취소 대기·합포장 대기·발송 회수 대기). 그 밖엔 null. */
  recoveryCode: string | null;
  /** 취소를 기다리는 박스(CANCEL_REPLAN_PENDING)면 줄마다 취소될 수량. 그 밖엔 null. */
  pendingCancellation: PendingCancellationLine[] | null;
  batchId: string | null;
  workItemId: string | null;
  workItemStatus: string | null;
  recipientMasked: string;
  /** 손에 든 송장과 맞춰 보는 용도의 가린 값 — 원문은 싣지 않는다. 스냅샷에 없으면 null */
  recipientAddressMasked: string | null;
  recipientPhoneMasked: string | null;
  /** 상자에 담긴 판매주문들의 주문 금액 합. 주문이 없거나 금액을 모르는 주문이 하나라도 있으면 null */
  orderAmount: number | null;
  /** 위탁 업체(3pl) 박스면 그 화주 이름 — 검수할 때 업체 물건임을 보여 준다. 자사 박스는 null */
  ownerName: string | null;
  /** 나누기로 이어진 상자 묶음 안에서 이 상자의 번호·수량(관리자 합포장 화면과 같은 정의). 나누지 않은 상자·빠진 상자는 null */
  split: ShipmentSplitShareDto | null;
  lines: ShipmentByWaybillLine[];
  /** 송장 상태(스펙 §10.5). 활성 작업 항목이 없으면 null — 시작된 배치에서 빠진 박스(withdrawn)만 예외. */
  labelState: LabelState | null;
  /** reprint_required 일 때 마지막 출력과 현재 품목 줄의 차이. */
  labelChanges: LabelItemChange[];
  /** unavailable 의 사유 코드. */
  labelIssue: string | null;
  /** 이탈 중이면 뺄 목록(스펙 §10.5 withdrawing). 그 밖엔 []. */
  removals: WithdrawalRemoval[];
  /** withdrawing 이면 활성 작업 항목의 exit_to, withdrawn 이면 마지막 작업 항목의 exit_to. 그 밖엔 null. */
  exitTo: 'draft' | 'canceled' | null;
  /** 결품 보고(POST shipments/:id/short-picks)에 필요한 버전. 활성 작업 항목과 active 세션이 둘 다 있을 때만 */
  shortPickContext: ShortPickContext | null;
}

export interface StationWaybillTarget {
  trackingNo: string;
  shipmentId: string;
  shipmentStatus: string;
  waybillId: string;
  manifestVersion: number;
  dispatchAttemptId: string | null;
  recipientMasked: string;
}

export interface StationWaybillReplayQuery {
  operationType: 'waybill_void' | 'recall';
  reason: string;
  idempotencyKey: string;
  trackingNo: string;
  warehouseId: string;
  actorId: string;
}

const STATION_WAYBILL_COMMANDS: Record<
  StationWaybillReplayQuery['operationType'],
  { commandType: string; keyOf: (idempotencyKey: string) => string }
> = {
  waybill_void: { commandType: 'shipment.waybill.void', keyOf: (key) => key.trim() },
  recall: { commandType: 'shipment.waybill.void-for-recall', keyOf: (key) => `${key}:waybill-void`.trim() },
};

const DISPATCHED_SHIPMENT_STATUSES: readonly string[] = ['shipped', 'in_transit', 'delivered'];

// `short_pick_recovery` 도 활성 상태다 — uq_outbound_work_item_active_shipment 는
// completed/excluded 만 제외한다. 열린 상태를 나열하면 이 예외 상태가 "작업 없음" 으로
// 조용히 보고된다. DB 자신의 "활성" 정의(종결 2개만 제외)를 그대로 따른다.
const TERMINAL_WORK_ITEM_STATUSES = ['completed', 'excluded'] as const;

@Injectable()
export class ShipmentWaybillReader {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly labelStates: WaybillLabelStateReader,
  ) {}

  async byTrackingNo(trackingNo: string, warehouseId?: string): Promise<ShipmentByWaybillResult> {
    const normalized = trackingNo.trim();
    return this.dbService.run(async (trx) => {
      const [waybill] = await trx
        .select({
          shipmentId: wmsTables.waybills.shipmentId,
          trackingNo: wmsTables.waybills.trackingNo,
          carrier: wmsTables.waybills.carrier,
          status: wmsTables.waybills.status,
        })
        .from(wmsTables.waybills)
        .where(
          and(
            eq(wmsTables.waybills.trackingNo, normalized),
            notInArray(wmsTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
          ),
        )
        .limit(1);
      if (!waybill) {
        const withdrawn = await this.withdrawnByVoidedWaybill(trx, normalized, warehouseId);
        if (withdrawn) return withdrawn;
        throw new NotFoundException(`Waybill not found for tracking number ${normalized}`);
      }

      const [shipment] = await trx
        .select({
          warehouseId: wmsTables.shipments.warehouseId,
          status: wmsTables.shipments.status,
          recoveryCode: wmsTables.shipments.recoveryCode,
          recipientSnapshot: wmsTables.shipments.recipientSnapshot,
          manifestVersion: wmsTables.shipments.manifestVersion,
        })
        .from(wmsTables.shipments)
        .where(eq(wmsTables.shipments.id, waybill.shipmentId))
        .limit(1);
      if (!shipment) throw new NotFoundException(`Shipment ${waybill.shipmentId} not found`);
      const shipmentWarehouseId = warehouseIdOf({ id: waybill.shipmentId, warehouseId: shipment.warehouseId });

      if (warehouseId !== undefined && warehouseId !== shipmentWarehouseId) {
        throw new ConflictException({
          code: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH',
          error: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH',
          message: 'Shipment belongs to another warehouse',
        });
      }

      const [workItem] = await trx
        .select({
          id: wmsTables.outboundBatchWorkItems.id,
          batchId: wmsTables.outboundBatchWorkItems.batchId,
          status: wmsTables.outboundBatchWorkItems.status,
          exitTo: wmsTables.outboundBatchWorkItems.exitTo,
          leaseVersion: wmsTables.outboundBatchWorkItems.leaseVersion,
        })
        .from(wmsTables.outboundBatchWorkItems)
        .where(
          and(
            eq(wmsTables.outboundBatchWorkItems.shipmentId, waybill.shipmentId),
            notInArray(wmsTables.outboundBatchWorkItems.status, [...TERMINAL_WORK_ITEM_STATUSES]),
          ),
        )
        .limit(1);

      const lines = await this.loadLines(trx, waybill.shipmentId);

      // 배치의 active session 위에서 SETTLED 를 제외한 커스터디 합계 — 박스를
      // 내려놨다가 다시 스캔하는 재개 흐름을 위해 SimpleOutboundService.pickedQtyForLine
      // 과 같은 집계를 여기서도 낸다. work item 이 없거나 active session 이 없으면
      // (아직 피킹을 시작 안 함) 모든 라인이 0 이다.
      const pickedByLine = new Map<string, number>();
      let activeSession: { id: string; version: number } | undefined;
      if (workItem) {
        const [session] = await trx
          .select({ id: wmsTables.batchInventorySessions.id, version: wmsTables.batchInventorySessions.version })
          .from(wmsTables.batchInventorySessions)
          .where(
            and(
              eq(wmsTables.batchInventorySessions.batchId, workItem.batchId),
              eq(wmsTables.batchInventorySessions.status, 'active'),
            ),
          )
          .limit(1);
        activeSession = session;
        if (session) {
          const balances = await trx
            .select({
              shipmentLineId: wmsTables.batchInventorySessionBalances.shipmentLineId,
              qty: sql<number>`coalesce(sum(${wmsTables.batchInventorySessionBalances.qty}), 0)::int`,
            })
            .from(wmsTables.batchInventorySessionBalances)
            .where(
              and(
                eq(wmsTables.batchInventorySessionBalances.sessionId, session.id),
                ne(wmsTables.batchInventorySessionBalances.custodyType, 'SETTLED'),
              ),
            )
            .groupBy(wmsTables.batchInventorySessionBalances.shipmentLineId);
          for (const balance of balances) {
            if (balance.shipmentLineId) pickedByLine.set(balance.shipmentLineId, Number(balance.qty));
          }
        }
      }

      const attributedByLocation = new Map<string, number>();
      if (activeSession) {
        const rows = await trx
          .select({
            shipmentLineId: wmsTables.batchInventorySessionBalances.shipmentLineId,
            sourceLocationId: wmsTables.batchInventorySessionBalances.sourceLocationId,
            qty: sql<number>`coalesce(sum(${wmsTables.batchInventorySessionBalances.qty}), 0)::int`,
          })
          .from(wmsTables.batchInventorySessionBalances)
          .where(
            and(
              eq(wmsTables.batchInventorySessionBalances.sessionId, activeSession.id),
              gt(wmsTables.batchInventorySessionBalances.qty, 0),
              inArray(wmsTables.batchInventorySessionBalances.custodyType, [...LINE_ATTRIBUTED_CUSTODY_TYPES]),
            ),
          )
          .groupBy(
            wmsTables.batchInventorySessionBalances.shipmentLineId,
            wmsTables.batchInventorySessionBalances.sourceLocationId,
          );
        for (const row of rows) {
          if (row.shipmentLineId && row.sourceLocationId)
            attributedByLocation.set(`${row.shipmentLineId}|${row.sourceLocationId}`, Number(row.qty));
        }
      }

      const allocations = workItem
        ? await this.loadAllocations(trx, workItem.id, attributedByLocation)
        : new Map<string, ShipmentByWaybillAllocation[]>();

      const label = await this.labelStates.forShipment(waybill.shipmentId, trx);
      const pendingCancellation =
        shipment.status === 'recovery_required' && shipment.recoveryCode === 'CANCEL_REPLAN_PENDING'
          ? await this.loadPendingCancellation(trx, waybill.shipmentId)
          : null;

      return {
        shipmentId: waybill.shipmentId,
        warehouseId: shipmentWarehouseId,
        trackingNo: waybill.trackingNo ?? normalized,
        carrier: waybill.carrier,
        waybillStatus: waybill.status,
        shipmentStatus: shipment.status,
        recoveryCode: shipment.recoveryCode ?? null,
        pendingCancellation,
        batchId: workItem?.batchId ?? null,
        workItemId: workItem?.id ?? null,
        workItemStatus: workItem?.status ?? null,
        recipientMasked: maskName(readRecipientName(shipment.recipientSnapshot)),
        recipientAddressMasked: maskRecipientAddress(shipment.recipientSnapshot),
        recipientPhoneMasked: maskRecipientPhone(shipment.recipientSnapshot),
        orderAmount: await this.loadOrderAmount(trx, waybill.shipmentId),
        ownerName: await this.loadOwnerName(trx, waybill.shipmentId),
        split: (await loadSplitShares(trx, [waybill.shipmentId])).get(waybill.shipmentId) ?? null,
        lines: lines.map((line) => ({
          ...line,
          pickedQty: pickedByLine.get(line.shipmentLineId) ?? 0,
          allocations: allocations.get(line.shipmentLineId) ?? [],
        })),
        labelState: label?.state ?? null,
        labelChanges: label?.changes ?? [],
        labelIssue: label?.issue ?? null,
        removals: workItem?.status === 'withdrawing' ? await loadWithdrawalRemovals(trx, workItem.id) : [],
        exitTo:
          workItem?.status === 'withdrawing'
            ? workItem.exitTo
            : label?.state === 'withdrawn'
              ? (label.exitTo ?? null)
              : null,
        shortPickContext:
          workItem && activeSession
            ? {
                workItemLeaseVersion: workItem.leaseVersion,
                sessionId: activeSession.id,
                sessionVersion: activeSession.version,
                manifestVersion: shipment.manifestVersion,
              }
            : null,
      };
    });
  }

  async stationTargetOf(trackingNo: string, warehouseId: string): Promise<StationWaybillTarget> {
    const normalized = trackingNo.trim();

    return this.dbService.run(async (trx) => {
      const [row] = await trx
        .select({
          waybillId: wmsTables.waybills.id,
          trackingNo: wmsTables.waybills.trackingNo,
          shipmentId: wmsTables.shipments.id,
          shipmentStatus: wmsTables.shipments.status,
          shipmentWarehouseId: wmsTables.shipments.warehouseId,
          manifestVersion: wmsTables.shipments.manifestVersion,
          recipientSnapshot: wmsTables.shipments.recipientSnapshot,
        })
        .from(wmsTables.waybills)
        .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.waybills.shipmentId))
        .where(
          and(
            eq(wmsTables.waybills.trackingNo, normalized),
            notInArray(wmsTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
          ),
        )
        .limit(1);
      if (!row) throw new NotFoundError(`Waybill not found for tracking number ${normalized}`);

      const shipmentWarehouseId = warehouseIdOf({ id: row.shipmentId, warehouseId: row.shipmentWarehouseId });
      if (warehouseId !== shipmentWarehouseId) {
        throw new ConflictException({
          code: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH',
          error: 'LOCATION_OUTBOUND_WAREHOUSE_MISMATCH',
          message: 'Shipment belongs to another warehouse',
        });
      }

      const [attempt] = await trx
        .select({ id: wmsTables.dispatchAttempts.id })
        .from(wmsTables.dispatchAttempts)
        .where(
          and(
            eq(wmsTables.dispatchAttempts.shipmentId, row.shipmentId),
            eq(wmsTables.dispatchAttempts.status, 'dispatched'),
          ),
        )
        .orderBy(desc(wmsTables.dispatchAttempts.attemptNo))
        .limit(1);

      return {
        trackingNo: row.trackingNo ?? normalized,
        shipmentId: row.shipmentId,
        shipmentStatus: row.shipmentStatus,
        waybillId: row.waybillId,
        manifestVersion: row.manifestVersion,
        dispatchAttemptId: attempt?.id ?? null,
        recipientMasked: maskName(readRecipientName(row.recipientSnapshot)),
      };
    });
  }

  async stationVoidTargetOf(trackingNo: string, warehouseId: string): Promise<StationWaybillTarget> {
    const target = await this.stationTargetOf(trackingNo, warehouseId);

    if (target.dispatchAttemptId || DISPATCHED_SHIPMENT_STATUSES.includes(target.shipmentStatus)) {
      throw new ConflictException({
        code: 'STATION_WAYBILL_ALREADY_DISPATCHED',
        error: 'STATION_WAYBILL_ALREADY_DISPATCHED',
        message: '이미 발송된 송장이에요. 발송취소를 쓰세요',
      });
    }

    return target;
  }

  async stationRecallTargetOf(
    trackingNo: string,
    warehouseId: string,
  ): Promise<StationWaybillTarget & { dispatchAttemptId: string }> {
    const target = await this.stationTargetOf(trackingNo, warehouseId);
    const { dispatchAttemptId } = target;

    if (!dispatchAttemptId) {
      throw new ConflictException({
        code: 'STATION_WAYBILL_NOT_DISPATCHED',
        error: 'STATION_WAYBILL_NOT_DISPATCHED',
        message: '발송되지 않은 송장이에요',
      });
    }

    return { ...target, dispatchAttemptId };
  }

  async stationReplayOf(
    query: StationWaybillReplayQuery,
  ): Promise<{ trackingNo: string; recipientMasked: string } | null> {
    const trackingNo = query.trackingNo.trim();

    return this.dbService.run(async (trx) => {
      const [row] = await trx
        .select({
          operatorId: wmsTables.shipmentOperations.operatorId,
          reason: wmsTables.shipmentOperations.reason,
          shipmentId: wmsTables.shipments.id,
          shipmentWarehouseId: wmsTables.shipments.warehouseId,
          recipientSnapshot: wmsTables.shipments.recipientSnapshot,
        })
        .from(wmsTables.shipmentOperations)
        .innerJoin(
          wmsTables.shipmentOperationMembers,
          and(
            eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
            eq(wmsTables.shipmentOperationMembers.role, 'source'),
          ),
        )
        .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentOperationMembers.shipmentId))
        .where(
          and(
            eq(wmsTables.shipmentOperations.type, query.operationType),
            eq(wmsTables.shipmentOperations.idempotencyKey, query.idempotencyKey),
          ),
        )
        .limit(1);
      if (!row) return null;

      const command = STATION_WAYBILL_COMMANDS[query.operationType];
      const [original] = await trx
        .select({ shipmentId: wmsTables.waybills.shipmentId, trackingNo: wmsTables.waybills.trackingNo })
        .from(wmsTables.fulfillmentCommandRequests)
        .innerJoin(wmsTables.waybills, eq(wmsTables.waybills.id, wmsTables.fulfillmentCommandRequests.resourceId))
        .where(
          and(
            eq(wmsTables.fulfillmentCommandRequests.commandType, command.commandType),
            eq(wmsTables.fulfillmentCommandRequests.idempotencyKey, command.keyOf(query.idempotencyKey)),
            eq(wmsTables.fulfillmentCommandRequests.resourceType, 'waybill'),
          ),
        )
        .limit(1);
      const sameRequest =
        original !== undefined &&
        original.shipmentId === row.shipmentId &&
        original.trackingNo?.trim() === trackingNo &&
        row.operatorId === query.actorId &&
        row.reason === query.reason &&
        row.shipmentWarehouseId === query.warehouseId;
      if (!sameRequest) {
        throw new ConflictException({
          code: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
          error: 'FULFILLMENT_IDEMPOTENCY_MISMATCH',
          message: 'Idempotency-Key was used for a different request',
        });
      }

      return { trackingNo, recipientMasked: maskName(readRecipientName(row.recipientSnapshot)) };
    });
  }

  /** 작업 항목의 배정 — 송장 품목 줄과 같은 순서(로케이션 코드 순). 수량 0 행은 송장에 없으므로 뺀다. */
  private async loadAllocations(
    trx: DbTx,
    workItemId: string,
    attributed: ReadonlyMap<string, number>,
  ): Promise<Map<string, ShipmentByWaybillAllocation[]>> {
    const rows = await trx
      .select({
        shipmentLineId: wmsTables.pickingSourceAllocations.shipmentLineId,
        sourceLocationId: wmsTables.pickingSourceAllocations.sourceLocationId,
        locationCode: wmsTables.locations.code,
        systemRole: wmsTables.locations.systemRole,
        shelfCode: wmsTables.skuShelfPositions.positionCode,
        qty: wmsTables.pickingSourceAllocations.qty,
      })
      .from(wmsTables.pickingSourceAllocations)
      .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.pickingSourceAllocations.sourceLocationId))
      .innerJoin(
        wmsTables.shipmentLines,
        eq(wmsTables.shipmentLines.id, wmsTables.pickingSourceAllocations.shipmentLineId),
      )
      .leftJoin(wmsTables.skuShelfPositions, eq(wmsTables.skuShelfPositions.skuId, wmsTables.shipmentLines.skuId))
      .where(eq(wmsTables.pickingSourceAllocations.workItemId, workItemId))
      .orderBy(
        asc(sql`${wmsTables.locations.code} collate "C"`),
        asc(wmsTables.pickingSourceAllocations.sourceLocationId),
      );
    const byLine = new Map<string, ShipmentByWaybillAllocation[]>();
    for (const row of rows) {
      if (row.qty <= 0) continue;
      const list = byLine.get(row.shipmentLineId) ?? [];
      list.push({
        sourceLocationId: row.sourceLocationId,
        locationCode: labelLocationCode(row),
        qty: row.qty,
        pickedQty: attributed.get(`${row.shipmentLineId}|${row.sourceLocationId}`) ?? 0,
      });
      byLine.set(row.shipmentLineId, list);
    }
    return byLine;
  }

  private async loadOwnerName(trx: DbTx, shipmentId: string): Promise<string | null> {
    const [row] = await trx
      .select({ name: wmsTables.holders.name })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(wmsTables.holders, eq(wmsTables.holders.id, wmsTables.fulfillmentOrders.ownerId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .limit(1);

    return row?.name ?? null;
  }

  private async loadOrderAmount(trx: DbTx, shipmentId: string): Promise<number | null> {
    const orders = await trx
      .selectDistinct({ id: wmsTables.salesOrders.id, totalAmount: wmsTables.salesOrders.totalAmount })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId));
    if (orders.length === 0) return null;

    let total = 0;
    for (const order of orders) {
      if (order.totalAmount === null) return null;
      total += order.totalAmount;
    }

    return total;
  }

  private async loadLines(trx: DbTx, shipmentId: string) {
    const lines = await trx
      .select({
        shipmentLineId: wmsTables.shipmentLines.id,
        skuId: wmsTables.shipmentLines.skuId,
        skuCode: wmsTables.skus.code,
        skuName: wmsTables.skus.name,
        qty: wmsTables.shipmentLines.qty,
        inspectedQty: wmsTables.shipmentLines.inspectedQty,
        lineVersion: wmsTables.shipmentLines.lineVersion,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    const skuIds = [...new Set(lines.map((line) => line.skuId))];
    const registered = skuIds.length
      ? await trx
          .select({ skuId: wmsTables.skuBarcodes.skuId, barcode: wmsTables.skuBarcodes.barcode })
          .from(wmsTables.skuBarcodes)
          .where(inArray(wmsTables.skuBarcodes.skuId, skuIds))
          .orderBy(asc(wmsTables.skuBarcodes.createdAt), asc(wmsTables.skuBarcodes.barcode))
      : [];
    const barcodesBySku = new Map<string, string[]>();
    for (const row of registered) barcodesBySku.set(row.skuId, [...(barcodesBySku.get(row.skuId) ?? []), row.barcode]);
    const imageFileIdsBySku = await readSkuImageFileIds(trx, skuIds);

    return lines.map((line) => ({
      ...line,
      barcodes: barcodesBySku.get(line.skuId) ?? [],
      imageFileIds: imageFileIdsBySku.get(line.skuId) ?? [],
    }));
  }

  /**
   * 전체 취소·결품으로 나간 박스는 송장이 무효라 활성 송장으로는 못 찾는다(정한 것 4). 작업자가 든 종이를 다시 스캔하면 «빠진 박스 · 송장은
   * 버리세요» 를 보여야 한다(스펙 §10.5 withdrawn, 정한 것 13) — 그 번호의 가장 최근 무효 송장으로 박스를 찾는다.
   */
  private async withdrawnByVoidedWaybill(
    trx: DbTx,
    trackingNo: string,
    warehouseId?: string,
  ): Promise<ShipmentByWaybillResult | null> {
    const [waybill] = await trx
      .select({
        id: wmsTables.waybills.id,
        shipmentId: wmsTables.waybills.shipmentId,
        trackingNo: wmsTables.waybills.trackingNo,
        carrier: wmsTables.waybills.carrier,
        status: wmsTables.waybills.status,
      })
      .from(wmsTables.waybills)
      .where(and(eq(wmsTables.waybills.trackingNo, trackingNo), eq(wmsTables.waybills.status, 'voided')))
      .orderBy(
        sql`${wmsTables.waybills.voidedAt} desc nulls last`,
        desc(wmsTables.waybills.createdAt),
        desc(wmsTables.waybills.id),
      )
      .limit(1);
    if (!waybill) return null;
    const [shipment] = await trx
      .select({
        warehouseId: wmsTables.shipments.warehouseId,
        status: wmsTables.shipments.status,
        recipientSnapshot: wmsTables.shipments.recipientSnapshot,
      })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, waybill.shipmentId))
      .limit(1);
    if (!shipment) return null;
    const shipmentWarehouseId = warehouseIdOf({ id: waybill.shipmentId, warehouseId: shipment.warehouseId });
    if (warehouseId !== undefined && warehouseId !== shipmentWarehouseId) return null;
    // 결품으로 빠진 초안 박스가 나중에 초안으로 취소되면 status 는 canceled 지만 이 송장은 결품이 무효화한 것이다 — 취소 이탈이 아니면 결품 이탈도 본다.
    const exitTo =
      (shipment.status === 'canceled' ? await this.canceledExit(trx, waybill.shipmentId) : null) ??
      (await this.shortPickExit(trx, waybill.shipmentId, waybill.id)) ??
      (await this.waitingCancelExit(trx, waybill.shipmentId, waybill.id, shipment.status));
    if (!exitTo) return null;
    const lines = await this.loadLines(trx, waybill.shipmentId);
    return {
      shipmentId: waybill.shipmentId,
      warehouseId: shipmentWarehouseId,
      trackingNo: waybill.trackingNo ?? trackingNo,
      carrier: waybill.carrier,
      waybillStatus: waybill.status,
      shipmentStatus: shipment.status,
      recoveryCode: null,
      pendingCancellation: null,
      batchId: null,
      workItemId: null,
      workItemStatus: null,
      recipientMasked: maskName(readRecipientName(shipment.recipientSnapshot)),
      recipientAddressMasked: maskRecipientAddress(shipment.recipientSnapshot),
      recipientPhoneMasked: maskRecipientPhone(shipment.recipientSnapshot),
      orderAmount: await this.loadOrderAmount(trx, waybill.shipmentId),
      ownerName: await this.loadOwnerName(trx, waybill.shipmentId),
      split: null,
      lines: lines.map((line) => ({ ...line, pickedQty: 0, allocations: [] })),
      labelState: 'withdrawn',
      labelChanges: [],
      labelIssue: null,
      removals: [],
      exitTo,
      shortPickContext: null,
    };
  }

  /** 박스가 기다리는 취소(가장 먼저 접수된 대기 오퍼레이션)의 줄별 수량. */
  private async loadPendingCancellation(trx: DbTx, shipmentId: string): Promise<PendingCancellationLine[] | null> {
    const pending = (await loadPendingCancellations(trx, [shipmentId])).get(shipmentId);
    return pending ? pending.lines.map(({ shipmentLineId, qty }) => ({ shipmentLineId, qty })) : null;
  }

  /** PR 3 — 마지막 작업 항목이 취소로 나갔다. */
  private async canceledExit(trx: DbTx, shipmentId: string): Promise<'canceled' | null> {
    const [last] = await trx
      .select({ status: wmsTables.outboundBatchWorkItems.status, exitTo: wmsTables.outboundBatchWorkItems.exitTo })
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId))
      .orderBy(desc(wmsTables.outboundBatchWorkItems.createdAt), desc(wmsTables.outboundBatchWorkItems.id))
      .limit(1);
    return last?.status === 'excluded' && last.exitTo === 'canceled' ? 'canceled' : null;
  }

  /**
   * 기다리던 취소를 들고 배치에서 나갔고 그 취소가 이 송장을 무효화했다 — 남은 몫이 있으면 다시 준비할 draft,
   * 전량 취소면 canceled. 무효화 명령 기록으로 송장을 잇는다(재발급으로 무효화된 다른 번호와 섞이지 않게) — 취소가
   * 무효화했거나, 관리자가 송장 무효화까지 골라 뺀 경우다.
   */
  private async waitingCancelExit(
    trx: DbTx,
    shipmentId: string,
    waybillId: string,
    shipmentStatus: string,
  ): Promise<'draft' | 'canceled' | null> {
    const [last] = await trx
      .select({
        workItemId: wmsTables.outboundBatchWorkItems.id,
        status: wmsTables.outboundBatchWorkItems.status,
        exitTo: wmsTables.outboundBatchWorkItems.exitTo,
        operationId: wmsTables.shipmentOperations.id,
        operationType: wmsTables.shipmentOperations.type,
        operationStatus: wmsTables.shipmentOperations.status,
      })
      .from(wmsTables.outboundBatchWorkItems)
      .innerJoin(
        wmsTables.shipmentOperations,
        eq(wmsTables.shipmentOperations.id, wmsTables.outboundBatchWorkItems.waitingOperationId),
      )
      .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId))
      .orderBy(desc(wmsTables.outboundBatchWorkItems.createdAt), desc(wmsTables.outboundBatchWorkItems.id))
      .limit(1);
    if (
      last?.status !== 'excluded' ||
      last.exitTo !== 'draft' ||
      last.operationType !== 'cancel' ||
      last.operationStatus !== 'completed'
    )
      return null;
    const [voided] = await trx
      .select({ id: wmsTables.fulfillmentCommandRequests.id })
      .from(wmsTables.fulfillmentCommandRequests)
      .where(
        and(
          eq(wmsTables.fulfillmentCommandRequests.commandType, 'shipment.waybill.void'),
          inArray(wmsTables.fulfillmentCommandRequests.idempotencyKey, [
            cancellationVoidKey(last.operationId, shipmentId),
            withdrawalVoidKey(last.workItemId, waybillId),
          ]),
          eq(wmsTables.fulfillmentCommandRequests.resourceId, waybillId),
        ),
      )
      .limit(1);
    if (!voided) return null;
    return shipmentStatus === 'canceled' ? 'canceled' : 'draft';
  }

  /** PR 4 — 이 송장을 결품 마무리가 무효화했다(ShortPickExitService.finish 가 after 스냅샷에 적는다). 박스가 다시 계획돼도 옛 번호는 그대로 빠진 박스다. */
  private async shortPickExit(trx: DbTx, shipmentId: string, waybillId: string): Promise<'draft' | null> {
    const [operation] = await trx
      .select({ id: wmsTables.shipmentOperations.id })
      .from(wmsTables.shipmentOperations)
      .innerJoin(
        wmsTables.shipmentOperationMembers,
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
          eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
        ),
      )
      .where(
        and(
          eq(wmsTables.shipmentOperations.type, 'short_pick'),
          eq(wmsTables.shipmentOperations.status, 'completed'),
          sql`${wmsTables.shipmentOperations.afterManifestSnapshot}->>'voidedWaybillId' = ${waybillId}`,
        ),
      )
      .limit(1);
    return operation ? 'draft' : null;
  }
}
