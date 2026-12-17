import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  UnauthorizedException,
  Injectable,
} from '@nestjs/common';
import { DbService, InjectTypedDb } from '@app/db';
import { type PermissionDecision } from '@app/authorization';
import { isForceDispatchDecision } from '../../../platform/auth/force-dispatch-authorization';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { OutboundBatchOrchestrator } from './outbound-batch-orchestrator.service';
import { PickingProcessService } from './picking-process.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { ShipmentDispatchService } from './shipment-dispatch.service';
import { BarcodeService } from '../../inventory/shared/services/barcode.service';
import { resolveSkuIdByBarcode } from './sku-barcode-resolution';
import { activePreparationSession, isBatchStarted } from './outbound-preparation.locks';
import { preparationBlocked, OutboundPreparationResult, PreparedOutboundResult } from './outbound-preparation-result';
import { isSimpleOutboundSupportedMethod } from '../picking/picking-method.contract';

// A structured key keeps new nested commands disjoint from every legacy string key.
export type OutboundCommandKey = string | { contract: 'location'; operation: 'start' | 'scan' | 'force'; key: string };
function nestedCommandKey(key: OutboundCommandKey, step: string): string {
  return typeof key === 'string'
    ? `simple:${key}:${step}`
    : `location-outbound:${JSON.stringify([key.operation, key.key, step])}`;
}

export interface SimpleOutboundActor {
  id: string;
  roles: string[];
}

export interface SimpleOutboundContext {
  batchId: string;
  workItemId: string;
  shipmentId: string;
  sessionId: string;
  leaseVersion: number;
}

export interface SimpleOutboundLineProgress {
  shipmentLineId: string;
  skuId: string;
  qty: number;
  pickedQty: number;
  inspectedQty: number;
}

export interface SimpleOutboundState {
  shipmentId: string;
  workItemStatus: string;
  status: 'in_progress' | 'shipped';
  dispatchAttemptId: string | null;
  lines: SimpleOutboundLineProgress[];
}

const PICKABLE_WORK_ITEM_STATUSES = ['queued', 'picking', 'ready_to_pack', 'packing'] as const;

@Injectable()
export class SimpleOutboundService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly batches: OutboundBatchOrchestrator,
    private readonly picking: PickingProcessService,
    private readonly workflowGate: FulfillmentWorkflowGate,
    private readonly commands: FulfillmentCommandService,
    private readonly dispatch: ShipmentDispatchService,
    private readonly barcode: BarcodeService,
  ) {}

  /**
   * 단순출고 스캔이 성립하기 위한 선행 상태를 확보한다 — 배치 work item·피킹 방식 확인, 배치가 시작됐는지 확인
   * (시작 전이면 BATCH_NOT_STARTED 로 막는다 — 시작은 「작업 시작」 하나뿐이고 여기서 시작하지 않는다), 작업 항목 잠금,
   * 활성 세션 확인, 피커 claim. 모두 호출자의 트랜잭션 안에서 돈다.
   */
  async prepare(
    shipmentId: string,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
  ): Promise<OutboundPreparationResult> {
    this.workflowGate.assertV2MutationAllowed('shipment.simple_outbound.prepare');
    if (!actor?.id) throw new UnauthorizedException('Authenticated actor is required');
    const initial = await this.loadWorkItem(shipmentId, tx);
    await this.assertBatchMethodSupported(initial.batchId, tx);
    // 배치 시작은 배치 카드의 「작업 시작」(POST /picking/v2/starts) 하나뿐이다(스펙 §6). 첫 스캔이 배치를 시작하던
    // 지연 시작은 송장 출력보다 배정이 늦게 일어나는 원인이라 없앴다.
    if (!(await isBatchStarted(initial.batchId, tx))) {
      return preparationBlocked(initial.batchId, null, 'BATCH_NOT_STARTED');
    }
    // 시작된 배치: 작업 항목 → 세션 순서를 지킨다.
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, initial.id))
      .for('update');
    if (
      !workItem ||
      workItem.batchId !== initial.batchId ||
      !(PICKABLE_WORK_ITEM_STATUSES as readonly string[]).includes(workItem.status)
    )
      throw this.conflict('PICKING_COMPONENT_CHANGED_RETRY', 'Active preparation changed while acquiring work item');
    const sessionId = await activePreparationSession(workItem.batchId, tx);
    if (!sessionId) return preparationBlocked(workItem.batchId, null, 'ACTIVE_WORK_REQUIRES_REVIEW');
    return this.claimPrepared(workItem, sessionId, actor, idempotencyKey, tx);
  }

  private async claimPrepared(
    workItem: typeof wmsTables.outboundBatchWorkItems.$inferSelect,
    sessionId: string,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
  ): Promise<OutboundPreparationResult> {
    const leaseVersion = await this.ensurePickerClaim(workItem, actor, idempotencyKey, tx);
    return {
      outcome: 'ready',
      context: {
        batchId: workItem.batchId,
        workItemId: workItem.id,
        shipmentId: workItem.shipmentId,
        sessionId,
        leaseVersion,
      },
    };
  }

  async scan(
    shipmentId: string,
    input: { barcode: string; quantity: number; actor: SimpleOutboundActor; idempotencyKey: string },
    tx?: DbTx,
  ): Promise<PreparedOutboundResult<SimpleOutboundState>> {
    this.workflowGate.assertV2MutationAllowed('shipment.simple_outbound.scan');
    if (!Number.isSafeInteger(input.quantity) || input.quantity <= 0) {
      throw new BadRequestException('quantity must be a positive integer');
    }
    return this.dbService.run(
      (outer) =>
        outer.transaction((savepoint) =>
          this.commands.execute<PreparedOutboundResult<SimpleOutboundState>>(
            {
              commandType: 'shipment.simple_outbound.scan',
              idempotencyKey: input.idempotencyKey,
              canonicalRequest: {
                shipmentId,
                barcode: input.barcode.trim(),
                quantity: input.quantity,
                actorId: input.actor.id,
              },
            },
            async (trx) => {
              const prepared = await this.prepare(shipmentId, input.actor, input.idempotencyKey, trx);
              if (prepared.outcome === 'preparation_blocked')
                return { response: prepared, resourceType: 'shipment', resourceId: shipmentId };
              const context = prepared.context;
              const skuId = await this.resolveSkuId(input.barcode, trx);
              await this.pickScanned(context, skuId, input.quantity, input.actor, input.idempotencyKey, trx);
              const settled = await this.settleIfFullyPicked(context, input.actor, input.idempotencyKey, trx);
              const state = await this.loadState(context, trx);
              return {
                response: { ...state, dispatchAttemptId: settled?.dispatchAttemptId ?? null },
                resourceType: 'shipment',
                resourceId: shipmentId,
                attemptId: settled?.dispatchAttemptId ?? undefined,
              };
            },
            savepoint,
          ),
        ),
      tx,
    );
  }

  /**
   * "예외적인 경우 강제출고 처리로 모두 스캔한 것으로 처리" — 남은 미피킹 수량을
   * 할당 로케이션 기준으로 강제 채운 뒤 완료하고, 실제 dispatch(권한 검사·감사
   * 로그 포함)는 `ShipmentDispatchService.forceDispatch` 에 맡긴다. 재고 부족
   * 신고 경로(short-picks)와는 무관하다 — 존재하지 않는 재고를 출고 처리하지 않는다.
   */
  async forceComplete(
    shipmentId: string,
    input: {
      reason: string;
      csCaseId?: string;
      note?: string;
      actor: SimpleOutboundActor;
      idempotencyKey: string;
      authorization: PermissionDecision | undefined;
    },
    tx?: DbTx,
  ): Promise<PreparedOutboundResult<SimpleOutboundState>> {
    this.workflowGate.assertV2MutationAllowed('shipment.simple_outbound.force');
    if (!isForceDispatchDecision(input.authorization))
      throw new ForbiddenException({
        code: 'FULFILLMENT_DISPATCH_FORCE_FORBIDDEN',
        message: 'Force dispatch scope is required',
      });
    if (!input.reason.trim()) throw new BadRequestException('reason is required');
    return this.dbService.run(
      (outer) =>
        outer.transaction((savepoint) =>
          this.commands.execute<PreparedOutboundResult<SimpleOutboundState>>(
            {
              commandType: 'shipment.simple_outbound.force',
              idempotencyKey: input.idempotencyKey,
              canonicalRequest: {
                shipmentId,
                reason: input.reason.trim(),
                csCaseId: input.csCaseId?.trim() || null,
                note: input.note?.trim() || null,
                actorId: input.actor.id,
              },
            },
            async (trx) => {
              const prepared = await this.prepare(shipmentId, input.actor, input.idempotencyKey, trx);
              if (prepared.outcome === 'preparation_blocked')
                return { response: prepared, resourceType: 'shipment', resourceId: shipmentId };
              const context = prepared.context;
              await this.forcePickRemaining(context, input.actor, input.idempotencyKey, trx);
              const forced = await this.completeAndForceDispatch(context, input, trx);
              const state = await this.loadState(context, trx);
              return {
                response: { ...state, dispatchAttemptId: forced.dispatchAttemptId },
                resourceType: 'shipment',
                resourceId: shipmentId,
                attemptId: forced.dispatchAttemptId ?? undefined,
              };
            },
            savepoint,
          ),
        ),
      tx,
    );
  }

  /**
   * 스캔목록 삭제 — 이 상자에 찍은 상품을 전부 제자리(AT_SOURCE)로 되돌리고 작업 항목을 queued 로 돌린다.
   * 배치와 다른 상자는 건드리지 않는다. 찍은 것이 없으면 아무것도 바꾸지 않는다.
   */
  async reset(
    shipmentId: string,
    input: { actor: SimpleOutboundActor; idempotencyKey: string },
    tx?: DbTx,
  ): Promise<PreparedOutboundResult<SimpleOutboundState>> {
    this.workflowGate.assertV2MutationAllowed('shipment.simple_outbound.reset');
    if (!input.actor?.id) throw new UnauthorizedException('Authenticated actor is required');
    return this.dbService.run(
      (outer) =>
        outer.transaction((savepoint) =>
          this.commands.execute<PreparedOutboundResult<SimpleOutboundState>>(
            {
              commandType: 'shipment.simple_outbound.reset',
              idempotencyKey: input.idempotencyKey,
              canonicalRequest: { shipmentId, actorId: input.actor.id },
            },
            async (trx) => {
              const state = await this.resetScans(shipmentId, input.actor, input.idempotencyKey, trx);

              return { response: state, resourceType: 'shipment', resourceId: shipmentId };
            },
            savepoint,
          ),
        ),
      tx,
    );
  }

  private async resetScans(
    shipmentId: string,
    actor: SimpleOutboundActor,
    idempotencyKey: string,
    tx: DbTx,
  ): Promise<SimpleOutboundState> {
    const [shipment] = await tx
      .select({ status: wmsTables.shipments.status })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (shipment?.status === 'shipped') {
      throw this.conflict('SIMPLE_OUTBOUND_ALREADY_SHIPPED', 'Shipment has already been shipped');
    }

    const initial = await this.loadWorkItem(shipmentId, tx);
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, initial.id))
      .for('update');
    if (
      !workItem ||
      workItem.batchId !== initial.batchId ||
      !(PICKABLE_WORK_ITEM_STATUSES as readonly string[]).includes(workItem.status)
    )
      throw this.conflict('PICKING_COMPONENT_CHANGED_RETRY', 'Active preparation changed while acquiring work item');

    const sessionId = await activePreparationSession(workItem.batchId, tx);
    const context = { shipmentId, workItemId: workItem.id, sessionId };
    if (workItem.status === 'queued') return this.loadState(context, tx);

    if (workItem.status === 'packing') {
      throw this.conflict('SIMPLE_OUTBOUND_RESET_NOT_ALLOWED', 'Inspection has already started for this shipment');
    }
    if (!sessionId) {
      throw this.conflict('SIMPLE_OUTBOUND_RESET_NOT_ALLOWED', 'Batch session needs review before resetting scans');
    }
    if (workItem.pickerId && workItem.pickerId !== actor.id) {
      throw this.conflict('SIMPLE_OUTBOUND_CLAIMED_BY_OTHER', 'Another worker is already picking this shipment');
    }

    const leaseVersion =
      workItem.status === 'picking'
        ? await this.ensurePickerClaim(workItem, actor, idempotencyKey, tx)
        : workItem.leaseVersion;
    await this.picking.unpickShipment(
      {
        batchId: workItem.batchId,
        sessionId,
        workItemId: workItem.id,
        shipmentId,
        actor: { id: actor.id, roles: actor.roles },
        expectedLeaseVersion: leaseVersion,
        idempotencyKey: nestedCommandKey(idempotencyKey, 'unpick'),
      },
      tx,
    );

    return this.loadState(context, tx);
  }

  /** Complete explicitly picked custody, then use the audited force-dispatch path. */
  async completeAndForceDispatch(
    context: SimpleOutboundContext,
    input: {
      reason: string;
      csCaseId?: string;
      note?: string;
      actor: SimpleOutboundActor;
      idempotencyKey: OutboundCommandKey;
      authorization: PermissionDecision | undefined;
    },
    trx: DbTx,
  ) {
    const [workItem] = await trx
      .select({
        status: wmsTables.outboundBatchWorkItems.status,
        leaseVersion: wmsTables.outboundBatchWorkItems.leaseVersion,
      })
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, context.workItemId))
      .limit(1);
    if (workItem?.status === 'picking') {
      await this.picking.completePick(
        {
          batchId: context.batchId,
          sessionId: context.sessionId,
          workItemId: context.workItemId,
          shipmentId: context.shipmentId,
          actor: { id: input.actor.id, roles: input.actor.roles },
          expectedLeaseVersion: workItem.leaseVersion,
          idempotencyKey: nestedCommandKey(input.idempotencyKey, 'complete'),
        },
        trx,
      );
    }
    const forced = await this.dispatch.forceDispatch(
      context.shipmentId,
      {
        reason: input.reason,
        csCaseId: input.csCaseId,
        note: input.note,
        actor: { id: input.actor.id, roles: input.actor.roles },
        idempotencyKey: nestedCommandKey(input.idempotencyKey, 'force'),
        authorization: input.authorization,
      },
      trx,
    );
    return forced;
  }

  /** 남은 필요 수량을 할당 로케이션 기준으로 채운다 — 작업자가 스캔을 생략한 몫이다. */
  private async forcePickRemaining(
    context: SimpleOutboundContext,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
  ): Promise<void> {
    const allocations = await tx
      .select({
        id: wmsTables.pickingSourceAllocations.id,
        shipmentLineId: wmsTables.pickingSourceAllocations.shipmentLineId,
        sourceLocationId: wmsTables.pickingSourceAllocations.sourceLocationId,
        qty: wmsTables.pickingSourceAllocations.qty,
        skuId: wmsTables.shipmentLines.skuId,
      })
      .from(wmsTables.pickingSourceAllocations)
      .innerJoin(
        wmsTables.shipmentLines,
        eq(wmsTables.shipmentLines.id, wmsTables.pickingSourceAllocations.shipmentLineId),
      )
      .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.pickingSourceAllocations.sourceLocationId))
      .where(
        and(
          eq(wmsTables.pickingSourceAllocations.workItemId, context.workItemId),
          eq(wmsTables.shipmentLines.shipmentId, context.shipmentId),
        ),
      )
      .orderBy(
        asc(wmsTables.pickingSourceAllocations.shipmentLineId),
        // 송장 품목 줄과 같은 순서(로케이션 코드 순, #986 스펙 §10.1-3) — 작업자가 송장대로 집었다고 보고 그 순서로 귀속한다(스펙 U11)
        asc(sql`${wmsTables.locations.code} collate "C"`),
        asc(wmsTables.pickingSourceAllocations.sourceLocationId),
      );

    for (const allocation of allocations) {
      const attributed = await this.attributedQty(
        context.sessionId,
        allocation.shipmentLineId,
        allocation.sourceLocationId,
        tx,
      );
      const missing = allocation.qty - attributed;
      if (missing <= 0) continue;
      await this.picking.scan(
        {
          strategy: 'discrete',
          stage: 'source',
          batchId: context.batchId,
          sessionId: context.sessionId,
          workItemId: context.workItemId,
          shipmentId: context.shipmentId,
          shipmentLineId: allocation.shipmentLineId,
          skuId: allocation.skuId,
          sourceLocationId: allocation.sourceLocationId,
          quantity: missing,
          actor: { id: actor.id, roles: actor.roles },
          expectedLeaseVersion: context.leaseVersion,
          idempotencyKey: nestedCommandKey(idempotencyKey, `force-pick:${allocation.id}`),
        },
        tx,
      );
    }
  }

  /** 바코드 → SKU. 검수(`resolveInspectionLine`)와 같은 4단계 해석 규칙을 공유 헬퍼로 쓴다. */
  async resolveSkuId(barcode: string, tx: DbTx): Promise<string> {
    const normalized = barcode.trim();
    if (!normalized) throw new BadRequestException('barcode is required');
    const skuId = await resolveSkuIdByBarcode(this.barcode, normalized, tx);
    if (!skuId) throw this.conflict('SIMPLE_OUTBOUND_BARCODE_UNKNOWN', 'Barcode does not resolve to a SKU');
    return skuId;
  }

  /**
   * 스캔 수량을 이 SKU 의 할당(allocation)들에 나눠 담는다. 한 라인이 여러
   * 로케이션에서 나올 수 있고(배정 한 줄 = 작업 항목+라인+로케이션), 전략의 과다피킹
   * 가드도 로케이션 단위라 분배가 필요하다.
   */
  async pickScanned(
    context: SimpleOutboundContext,
    skuId: string,
    quantity: number,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
    source?: { sourceLocationId: string; shipmentLineId?: string },
  ): Promise<void> {
    const allocations = await tx
      .select({
        id: wmsTables.pickingSourceAllocations.id,
        shipmentLineId: wmsTables.pickingSourceAllocations.shipmentLineId,
        sourceLocationId: wmsTables.pickingSourceAllocations.sourceLocationId,
        qty: wmsTables.pickingSourceAllocations.qty,
      })
      .from(wmsTables.pickingSourceAllocations)
      .innerJoin(
        wmsTables.shipmentLines,
        eq(wmsTables.shipmentLines.id, wmsTables.pickingSourceAllocations.shipmentLineId),
      )
      .innerJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.pickingSourceAllocations.sourceLocationId))
      .where(
        and(
          eq(wmsTables.pickingSourceAllocations.workItemId, context.workItemId),
          eq(wmsTables.shipmentLines.shipmentId, context.shipmentId),
          eq(wmsTables.shipmentLines.skuId, skuId),
          source ? eq(wmsTables.pickingSourceAllocations.sourceLocationId, source.sourceLocationId) : undefined,
          source?.shipmentLineId ? eq(wmsTables.shipmentLines.id, source.shipmentLineId) : undefined,
        ),
      )
      .orderBy(
        asc(wmsTables.pickingSourceAllocations.shipmentLineId),
        // 송장 품목 줄과 같은 순서(로케이션 코드 순, #986 스펙 §10.1-3) — 작업자가 송장대로 집었다고 보고 그 순서로 귀속한다(스펙 U11)
        asc(sql`${wmsTables.locations.code} collate "C"`),
        asc(wmsTables.pickingSourceAllocations.sourceLocationId),
      );
    if (allocations.length === 0) {
      if (source)
        throw this.conflict(
          'LOCATION_OUTBOUND_SOURCE_MISMATCH',
          'No allocation for the scanned SKU at the selected source',
        );
      throw await this.notInShipment(skuId, tx);
    }

    // Location-aware requests must fail before any picking.scan call, with no fallback.
    if (source) {
      let available = 0;
      for (const allocation of allocations) {
        available += Math.max(
          0,
          allocation.qty -
            (await this.attributedQty(context.sessionId, allocation.shipmentLineId, allocation.sourceLocationId, tx)),
        );
      }
      if (quantity > available) {
        throw this.conflict('LOCATION_OUTBOUND_OVERSCAN', 'Quantity exceeds the selected source allocation');
      }
    }
    let remaining = quantity;
    for (const allocation of allocations) {
      if (remaining === 0) break;
      const attributed = await this.attributedQty(
        context.sessionId,
        allocation.shipmentLineId,
        allocation.sourceLocationId,
        tx,
      );
      const free = allocation.qty - attributed;
      if (free <= 0) continue;
      const take = Math.min(free, remaining);
      await this.picking.scan(
        {
          strategy: 'discrete',
          stage: 'source',
          batchId: context.batchId,
          sessionId: context.sessionId,
          workItemId: context.workItemId,
          shipmentId: context.shipmentId,
          shipmentLineId: allocation.shipmentLineId,
          skuId,
          sourceLocationId: allocation.sourceLocationId,
          quantity: take,
          actor: { id: actor.id, roles: actor.roles },
          expectedLeaseVersion: context.leaseVersion,
          idempotencyKey: nestedCommandKey(idempotencyKey, `pick:${allocation.id}`),
        },
        tx,
      );
      remaining -= take;
    }
    if (remaining > 0) {
      throw this.conflict(
        'SIMPLE_OUTBOUND_OVERSCAN',
        `Scan exceeds the remaining allocated quantity for this SKU by ${remaining}`,
      );
    }
  }

  /** 전략의 과다피킹 가드와 같은 집계 — SETTLED 를 제외한 커스터디 합계. */
  async attributedQty(sessionId: string, shipmentLineId: string, sourceLocationId: string, tx: DbTx): Promise<number> {
    const [row] = await tx
      .select({ qty: sql<number>`coalesce(sum(${wmsTables.batchInventorySessionBalances.qty}), 0)::int` })
      .from(wmsTables.batchInventorySessionBalances)
      .where(
        and(
          eq(wmsTables.batchInventorySessionBalances.sessionId, sessionId),
          eq(wmsTables.batchInventorySessionBalances.shipmentLineId, shipmentLineId),
          eq(wmsTables.batchInventorySessionBalances.sourceLocationId, sourceLocationId),
          ne(wmsTables.batchInventorySessionBalances.custodyType, 'SETTLED'),
        ),
      );
    return Number(row?.qty ?? 0);
  }

  /** `attributedQty` 와 같은 집계를 로케이션 없이 라인 전체로 — `loadState` 와 공유한다. */
  private async pickedQtyForLine(sessionId: string, shipmentLineId: string, tx: DbTx): Promise<number> {
    const [row] = await tx
      .select({ qty: sql<number>`coalesce(sum(${wmsTables.batchInventorySessionBalances.qty}), 0)::int` })
      .from(wmsTables.batchInventorySessionBalances)
      .where(
        and(
          eq(wmsTables.batchInventorySessionBalances.sessionId, sessionId),
          eq(wmsTables.batchInventorySessionBalances.shipmentLineId, shipmentLineId),
          ne(wmsTables.batchInventorySessionBalances.custodyType, 'SETTLED'),
        ),
      );
    return Number(row?.qty ?? 0);
  }

  /**
   * 박스 전 라인이 피킹됐으면 완료 → 패커 claim → 검수를 이어서 돈다. 검수는
   * 전략 밖(shipment-dispatch)이고 완료(HAND_IN·ready_to_pack) 이후에만 성립하므로
   * 라인별로 교차할 수 없다 — 그래서 여기서 한 번에 재생한다.
   */
  async settleIfFullyPicked(
    context: SimpleOutboundContext,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
  ): Promise<{ dispatchAttemptId: string | null } | null> {
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        qty: wmsTables.shipmentLines.qty,
        inspectedQty: wmsTables.shipmentLines.inspectedQty,
      })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, context.shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));

    const pending: Array<{ shipmentLineId: string; quantity: number }> = [];
    for (const line of lines) {
      const picked = await this.pickedQtyForLine(context.sessionId, line.id, tx);
      if (picked < line.qty) return null; // 아직 남았다 — 완료하지 않는다
      if (line.inspectedQty < line.qty) {
        pending.push({ shipmentLineId: line.id, quantity: line.qty - line.inspectedQty });
      }
    }
    if (pending.length === 0) return null;

    const [beforeComplete] = await tx
      .select({
        status: wmsTables.outboundBatchWorkItems.status,
        leaseVersion: wmsTables.outboundBatchWorkItems.leaseVersion,
      })
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, context.workItemId))
      .limit(1);
    if (beforeComplete?.status === 'picking') {
      await this.picking.completePick(
        {
          batchId: context.batchId,
          sessionId: context.sessionId,
          workItemId: context.workItemId,
          shipmentId: context.shipmentId,
          actor: { id: actor.id, roles: actor.roles },
          expectedLeaseVersion: beforeComplete.leaseVersion,
          idempotencyKey: nestedCommandKey(idempotencyKey, 'complete'),
        },
        tx,
      );
    }

    const [beforePack] = await tx
      .select({
        status: wmsTables.outboundBatchWorkItems.status,
        leaseVersion: wmsTables.outboundBatchWorkItems.leaseVersion,
      })
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, context.workItemId))
      .limit(1);
    if (beforePack?.status === 'ready_to_pack') {
      await this.batches.claimPacker(
        context.workItemId,
        { expectedLeaseVersion: beforePack.leaseVersion },
        nestedCommandKey(idempotencyKey, 'claim-packer'),
        { id: actor.id, roles: actor.roles },
        tx,
      );
    }

    const inspected = await this.dispatch.inspectShipmentLines(
      context.shipmentId,
      {
        entries: pending,
        actor: { id: actor.id, roles: actor.roles },
        idempotencyKey: nestedCommandKey(idempotencyKey, 'inspect'),
      },
      tx,
    );
    return { dispatchAttemptId: inspected.dispatchAttemptId };
  }

  async loadState(
    context: { shipmentId: string; workItemId: string | null; sessionId: string | null },
    tx: DbTx,
  ): Promise<SimpleOutboundState> {
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        inspectedQty: wmsTables.shipmentLines.inspectedQty,
      })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, context.shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    const progress: SimpleOutboundLineProgress[] = [];
    for (const line of lines) {
      const picked = context.sessionId ? await this.pickedQtyForLine(context.sessionId, line.id, tx) : 0;
      progress.push({
        shipmentLineId: line.id,
        skuId: line.skuId,
        qty: line.qty,
        pickedQty: Math.max(picked, line.inspectedQty),
        inspectedQty: line.inspectedQty,
      });
    }
    const [workItem] = context.workItemId
      ? await tx
          .select({ status: wmsTables.outboundBatchWorkItems.status })
          .from(wmsTables.outboundBatchWorkItems)
          .where(eq(wmsTables.outboundBatchWorkItems.id, context.workItemId))
          .limit(1)
      : [];
    const [shipment] = await tx
      .select({ status: wmsTables.shipments.status })
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, context.shipmentId))
      .limit(1);
    return {
      shipmentId: context.shipmentId,
      workItemStatus: workItem?.status ?? 'unknown',
      status: shipment?.status === 'shipped' ? 'shipped' : 'in_progress',
      dispatchAttemptId: null,
      lines: progress,
    };
  }

  private async loadWorkItem(shipmentId: string, tx: DbTx) {
    const [workItem] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
          inArray(wmsTables.outboundBatchWorkItems.status, [...PICKABLE_WORK_ITEM_STATUSES]),
        ),
      )
      .limit(1);
    if (!workItem) {
      const [leaving] = await tx
        .select({ id: wmsTables.outboundBatchWorkItems.id })
        .from(wmsTables.outboundBatchWorkItems)
        .where(
          and(
            eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
            eq(wmsTables.outboundBatchWorkItems.status, 'withdrawing'),
          ),
        )
        .limit(1);
      if (leaving) throw this.conflict('SHIPMENT_WITHDRAWN', `Shipment ${shipmentId} is leaving its batch`);
      throw this.conflict(
        'SIMPLE_OUTBOUND_WORK_ITEM_MISSING',
        'Shipment is not part of an open outbound batch — ask the manager to add it',
      );
    }
    return workItem;
  }

  /**
   * 단순출고가 다룰 수 없는 방식의 배치를 거른다. prepare 가 배치 시작 여부를 보기 전에 부른다 — 시작 전
   * 배치(BATCH_NOT_STARTED)든 시작된 배치(관리자가 admin-web 에서 시작해 둔 배치 포함)든 방식이 틀리면 같은 거절이다.
   *
   * 락을 걸지 않는다 — picking_method 는 outbound-batch-orchestrator.service.ts:116 의
   * INSERT 이후 갱신 경로가 없다(UPDATE 문 0건). loadWorkItem 은 잠그지 않는다 — 시작된 배치
   * 분기가 작업 항목을 따로 잠근다. 조인 대신 별도 쿼리인 이유는 그 잠금이 배치 행까지 번져 같은 배치의 작업자들이
   * 직렬화되는 것을 막기 위해서다.
   */
  private async assertBatchMethodSupported(batchId: string, tx: DbTx): Promise<void> {
    const [batch] = await tx
      .select({ pickingMethod: wmsTables.outboundBatches.pickingMethod })
      .from(wmsTables.outboundBatches)
      .where(eq(wmsTables.outboundBatches.id, batchId))
      .limit(1);
    // 열린 work item 의 FK 가 배치 존재를 보장한다 — 비어 있으면 데이터 손상이지 도메인 충돌이 아니다.
    if (!batch) {
      throw new Error(`Outbound batch ${batchId} referenced by an open work item is missing`);
    }
    if (!isSimpleOutboundSupportedMethod(batch.pickingMethod)) {
      throw this.conflict(
        'SIMPLE_OUTBOUND_METHOD_UNSUPPORTED',
        `Simple outbound handles discrete picking only — this batch uses ${batch.pickingMethod}`,
      );
    }
  }

  private async ensurePickerClaim(
    workItem: typeof wmsTables.outboundBatchWorkItems.$inferSelect,
    actor: SimpleOutboundActor,
    idempotencyKey: OutboundCommandKey,
    tx: DbTx,
  ): Promise<number> {
    const leaseActive = workItem.leaseExpiresAt !== null && workItem.leaseExpiresAt.getTime() > Date.now();
    if (workItem.pickerId && workItem.pickerId !== actor.id && !workItem.pickerReleasedAt && leaseActive) {
      throw this.conflict('SIMPLE_OUTBOUND_CLAIMED_BY_OTHER', 'Another worker is already picking this shipment');
    }
    // 내 것이면서 리스가 아직 살아있을 때만 짧은 경로. 만료(15분, LEASE_MS)됐으면 조용히 다시 claim 해
    // 리스를 연장한다 — 안 그러면 prepare 는 성공을 돌려주는데 이어지는 피킹 스캔이
    // `lockAndAssertPickerClaim` 의 만료 검사(discrete-picking.strategy.ts:821-822)에서 거부된다.
    // claim 의 CAS 는 `소유자 없음 OR leaseExpiresAt <= now`(outbound-batch-orchestrator.service.ts:694-697)
    // 라 만료된 자기 소유 재-claim 이 허용된다. 그 사이 남이 가져갔으면 위 가드가 CLAIMED_BY_OTHER 로 막는다.
    if (workItem.pickerId === actor.id && workItem.status !== 'queued' && leaseActive) {
      return workItem.leaseVersion;
    }

    // 같은 작업자가 든 다른 박스는 내려놓은 것으로 본다(스테이션 U13 — 송장을 찍어 박스를 옮겨 간다).
    const claimed = await this.batches.claimPicker(
      workItem.id,
      { expectedLeaseVersion: workItem.leaseVersion },
      nestedCommandKey(idempotencyKey, 'claim-picker'),
      { id: actor.id, roles: actor.roles },
      tx,
      { putDownOwnOtherBox: true },
    );
    return claimed.workItem.leaseVersion;
  }

  // `error` 를 `code` 와 나란히 싣는다 — GlobalExceptionFilter 는 `errorResponse.error` 가
  // 있으면 그대로 응답의 `error` 필드로 내보내고, 없으면 상태코드별 일반 문자열(409→'CONFLICT')로
  // 뭉갠다. `error` 없이 `code` 만 실으면 앱은 모든 단순출고 409 를 구분 못 하고 "다른 작업자가
  // 먼저 변경했어요" 하나로만 본다 — SKU_NOT_IN_SHIPMENT·OVERSCAN·CLAIMED_BY_OTHER 가 다 같은 문구가 된다.
  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, error: code, message });
  }

  /** 이 상자에 없는 상품 — 작업자가 무엇을 잘못 집었는지 알 수 있게 찍은 상품의 이름을 함께 싣는다 */
  private async notInShipment(skuId: string, tx: DbTx): Promise<ConflictException> {
    const code = 'SIMPLE_OUTBOUND_SKU_NOT_IN_SHIPMENT';
    const [sku] = await tx
      .select({ name: wmsTables.skus.name })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.id, skuId))
      .limit(1);
    return new ConflictException({
      code,
      error: code,
      message: 'No allocation for the scanned SKU at the selected source',
      ...(sku?.name ? { scannedSkuName: sku.name } : {}),
    });
  }
}
