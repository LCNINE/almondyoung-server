import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { ApplicationException, ConflictError } from '@app/shared';
import { DbService, InjectTypedDb } from '@app/db';
import { and, asc, desc, eq, gte, inArray, isNotNull, isNull, like, lt, ne, notInArray, or, sql } from 'drizzle-orm';
import {
  ClaimBatchWorkItemDto,
  CreateOutboundBatchV2Dto,
  EligibleShipmentResponseDto,
  ExcludeShipmentFromBatchDto,
  HandoffBatchWorkItemDto,
  JoinCandidateResponseDto,
  OutboundBatchActor,
  OutboundBatchCommandResponseDto,
  OutboundBatchV2DetailDto,
  OutboundBatchStatusCountsDto,
  OutboundBatchV2ListItemDto,
  OutboundBatchWorkItemResponseDto,
} from '../dto/outbound-batch-v2.dto';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { STRATEGY_BY_PICKING_METHOD } from '../picking/picking-method.contract';
import { joinBlocked } from '../picking/allocation/allocation.errors';
import { describeStartBlockers, dispatchBlocker } from '../picking/allocation/allocation.locks';
import { StartBlocker } from '../picking/allocation/allocation.types';
import { AuditService } from '../../inventory/shared/services/audit.service';
import { loadNotOursShipmentIds } from './sellmate-handed-over-shipments';
import { loadHeldShipmentIds } from '../stock-hold/held-shipments';
import { canonicalFulfillmentRequestHash, FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { ShipmentPlanningService } from './shipment-planning.service';
import { ConsolidationService } from './consolidation.service';
import { WaybillService } from '../waybill/waybill.service';
import { BoxAllocationManager, notJoinable } from './box-allocation.manager';
import { BoxWithdrawalService } from './box-withdrawal.service';
import { ACTIVE_WORK_ITEM_STATUSES } from './work-item-status';
import { findShipmentIdsByCode } from './join-candidate.queries';
import { isAppPrintable } from '../waybill/waybill-label-content.assembler';
import { WAYBILL_TERMINAL_STATUSES } from '../waybill/waybill.constants';
import { kstDateKey } from '../order-steps/order-steps.reader';
import { maskName, readRecipientName } from '../reader/shipment-waybill.reader';
import { loadPendingCancellations, PendingCancellation } from '../reader/pending-cancellations';
import { loadOpenScanRejections, OpenScanRejection } from '../reader/scan-rejections';
import { PermissionCheckpoints } from '@app/authorization';
import { authzSubjectOf } from '../../../platform/auth/system-actor';
import { warehouseIdOf } from '../shipment/shipment-owner';
import { REQUIRED_RECIPIENT_FIELDS } from '../waybill/waybill-request.assembler';

const TERMINAL_FOR_BATCH_STATUSES = ['completed', 'excluded'] as const;
const LEASE_MS = 15 * 60_000;

type WorkItemRow = typeof wmsTables.outboundBatchWorkItems.$inferSelect;
type BatchRow = typeof wmsTables.outboundBatches.$inferSelect;
type ShipmentRow = typeof wmsTables.shipments.$inferSelect;

type EligibilityAggregate = {
  shipment: ShipmentRow;
  fulfillmentOrderIds: string[];
  lines: Array<{
    id: string;
    fulfillmentOrderId: string;
    skuId: string;
    qty: number;
    reservedQty: number;
    inspectedQty: number;
    fulfillmentMode: string | null;
    stockType: string;
  }>;
};

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

@Injectable()
export class OutboundBatchOrchestrator {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly commands: FulfillmentCommandService,
    private readonly invariant: FulfillmentInvariantService,
    private readonly waybills: WaybillService,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
    private readonly moduleRef: ModuleRef,
    private readonly boxes: BoxAllocationManager,
    private readonly withdrawals: BoxWithdrawalService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  /** 남이 잡은 작업을 넘기거나 되돌릴 수 있는가. */
  private supervises(actor: { readonly id: string; readonly roles: readonly string[] }): boolean {
    return this.checkpoints.check('fulfillment.work_supervise', authzSubjectOf(actor), ['fulfillment.work.supervise']);
  }

  async createBatch(
    dto: CreateOutboundBatchV2Dto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
  ): Promise<{ operationId: string; batchId: string }> {
    this.workflowGate.assertV2MutationAllowed('outbound_batch.create');
    const requiredStrategy = STRATEGY_BY_PICKING_METHOD[dto.pickingMethod];
    if (dto.pickingMethod === 'multi_order') {
      if (dto.cartCapacity === undefined || dto.cartCapacity === null) {
        throw new BadRequestException('cartCapacity is required for multi_order batches');
      }
    } else if (dto.cartCapacity !== undefined && dto.cartCapacity !== null) {
      throw new BadRequestException(`cartCapacity is only allowed for multi_order batches (got ${dto.pickingMethod})`);
    }
    return this.commands.execute(
      {
        commandType: 'outbound_batch.create',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, ...dto },
      },
      async (trx, commandRequestId) => {
        const [warehouse] = await trx
          .select({
            id: wmsTables.warehouses.id,
            supportedPickingStrategies: wmsTables.warehouses.supportedPickingStrategies,
          })
          .from(wmsTables.warehouses)
          .where(eq(wmsTables.warehouses.id, dto.warehouseId))
          .limit(1);
        if (!warehouse) throw new NotFoundException(`Warehouse ${dto.warehouseId} not found`);
        if (!warehouse.supportedPickingStrategies?.includes(requiredStrategy)) {
          throw this.conflict(
            'OUTBOUND_BATCH_METHOD_NOT_SUPPORTED',
            `Warehouse ${dto.warehouseId} does not support ${requiredStrategy}, required by picking method ${dto.pickingMethod}`,
          );
        }

        const batchNumber = await this.nextBatchNumber(trx);
        const [batch] = await trx
          .insert(wmsTables.outboundBatches)
          .values({
            batchNumber,
            warehouseId: dto.warehouseId,
            pickingMethod: dto.pickingMethod,
            cartCapacity: dto.cartCapacity ?? null,
            name: dto.name?.trim() || batchNumber,
            scheduledPickingAt: dto.scheduledPickingAt,
            status: 'created',
          })
          .returning();
        await this.auditCommand(trx, actor, 'outbound_batch.create', batch.id, {
          commandRequestId,
          warehouseId: batch.warehouseId,
          pickingMethod: batch.pickingMethod,
          cartCapacity: batch.cartCapacity,
        });
        const response = { operationId: commandRequestId, batchId: batch.id };
        return { response, resourceType: 'outbound_batch', resourceId: batch.id };
      },
      tx,
    );
  }

  /** 같은 날 동시에 만들어도 번호가 겹치지 않게 트랜잭션 잠금 안에서 그날의 마지막 순번 다음을 준다 */
  private async nextBatchNumber(trx: DbTx): Promise<string> {
    const prefix = `OB-${kstDateKey(new Date()).replace(/-/g, '')}-`;
    await trx.execute(sql`select pg_advisory_xact_lock(hashtext('outbound_batch_number'))`);
    const [last] = await trx
      .select({ batchNumber: wmsTables.outboundBatches.batchNumber })
      .from(wmsTables.outboundBatches)
      .where(like(wmsTables.outboundBatches.batchNumber, `${prefix}%`))
      .orderBy(desc(sql`length(${wmsTables.outboundBatches.batchNumber})`), desc(wmsTables.outboundBatches.batchNumber))
      .limit(1);
    const next = last ? Number(last.batchNumber.slice(prefix.length)) + 1 : 1;

    return `${prefix}${String(next).padStart(3, '0')}`;
  }

  async addShipment(
    batchId: string,
    shipmentId: string,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
  ): Promise<OutboundBatchCommandResponseDto> {
    this.workflowGate.assertV2MutationAllowed('outbound_batch.shipment.add');
    return this.commands.execute(
      {
        commandType: 'outbound_batch.shipment.add',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, batchId, shipmentId },
      },
      async (trx, commandRequestId) => {
        const aggregate = await this.lockEligibilityAggregate(shipmentId, trx);
        // The invariant lock already owns any existing work-item row for this shipment.
        // Reject a duplicate before taking the batch lock so a concurrent add cannot form
        // shipment-work-item -> batch vs batch -> active-work-item lock inversion.
        await this.assertNoActiveWorkItem(shipmentId, trx);
        // started_at 은 한 번만 쓰인다 — 잠그지 않은 읽기로 갈래를 정해도 «시작됨» 은 뒤집히지 않는다.
        const [peek] = await trx
          .select({ startedAt: wmsTables.outboundBatches.startedAt })
          .from(wmsTables.outboundBatches)
          .where(eq(wmsTables.outboundBatches.id, batchId))
          .limit(1);
        if (!peek) throw new NotFoundException(`Outbound batch ${batchId} not found`);
        if (peek.startedAt) return this.joinStartedBatch(batchId, aggregate, actor, commandRequestId, trx);
        // Canonical component locks precede batch/work-item locks in every membership command.
        // 잠금을 기다리는 사이 시작됐으면 lockOpenBatch 가 OUTBOUND_BATCH_STARTED_RETRY 로 거절한다(아무것도 쓰기 전).
        const batch = await this.lockOpenBatch(batchId, trx);
        await this.assertCartCapacity(batch, trx);
        const eligible = await this.assertEligible(batch, aggregate, trx);

        let workItem: WorkItemRow;
        try {
          [workItem] = await trx
            .insert(wmsTables.outboundBatchWorkItems)
            .values({ batchId, shipmentId, status: 'queued' })
            .returning();
        } catch (error) {
          if (this.isActiveWorkItemUniqueViolation(error)) {
            throw this.conflict(
              'SHIPMENT_ACTIVE_WORK_ITEM',
              `Shipment ${shipmentId} already belongs to an active batch work item`,
            );
          }
          throw error;
        }
        await this.auditCommand(trx, actor, 'outbound_batch.shipment.add', workItem.id, {
          commandRequestId,
          batchId,
          shipmentId,
          waybillId: eligible.waybillId,
          manifestVersion: aggregate.shipment.manifestVersion,
          reservationVersion: aggregate.shipment.reservationVersion,
        });
        const response = { operationId: commandRequestId, workItem: this.workItemResponse(workItem) };
        return { response, resourceType: 'outbound_batch_work_item', resourceId: workItem.id };
      },
      tx,
    );
  }

  /**
   * 합류(스펙 §7) — 한 트랜잭션: 세션 잠금 → 박스 조건 → 닫힘 판정 → 작업 항목 → 배정 계획 → (막히면 전부 보고) → 배정·인계.
   *
   * 배치 행과 다른 박스의 작업 항목은 잠그지 않는다. 발송은 «작업 항목 → 세션» 으로 잡는데 여기서 세션을 쥔 채 다른 박스의
   * 작업 항목을 잠그면 교착한다. 대신 세션 잠금이 같은 배치의 합류·발송 완료와 줄을 세운다 — 그 아래에서 읽는 작업 항목
   * 상태(닫힘 판정·카트 정원)는 동시 합류가 바꿀 수 없고, 발송 완료가 우리보다 늦게 커밋되면 새 박스가 배치를 연 채로 둔다.
   * 불변식 검사기가 이 박스의 옛 배치 세션을 이미 잠갔을 수 있다(재합류) — 그래도 방향은 «구성요소 → 세션 → 프로필·SKU 행 →
   * 가용 잠금 → 원장» 하나다.
   */
  private async joinStartedBatch(
    batchId: string,
    aggregate: EligibilityAggregate,
    actor: OutboundBatchActor,
    commandRequestId: string,
    trx: DbTx,
  ): Promise<{ response: OutboundBatchCommandResponseDto; resourceType: string; resourceId: string }> {
    const shipmentId = aggregate.shipment.id;
    const [batch] = await trx
      .select()
      .from(wmsTables.outboundBatches)
      .where(eq(wmsTables.outboundBatches.id, batchId))
      .limit(1);
    if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
    // 세션을 박스 조건(배송 프로필·SKU 행 FOR UPDATE)보다 먼저 잡는다. 배치 시작과 시작 전 추가는 불변식 검사기에서
    // 옛 배치 세션을 잡은 «뒤에» 프로필·SKU 행을 잠근다 — 여기서 프로필·SKU 를 쥔 채 세션을 기다리면 그들과 교착한다
    // (예: 이 배치에서 빠졌던 박스의 재합류는 검사기에서 이 세션을 먼저 잡고 프로필을 기다린다).
    const session = await this.boxes.lockOpenSession(batchId, trx);
    await this.assertJoinableBox(batch, aggregate, trx);
    const workItems = await trx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId));
    const status = this.derivedBatchStatus(batch, workItems);
    if (status === 'completed' || status === 'canceled') throw notJoinable(batchId, status);
    if (!session || session.status !== 'active') {
      throw notJoinable(batchId, `inventory session is ${session?.status ?? 'not open'}`);
    }
    await this.assertCartCapacity(batch, trx);
    const waybillBlockers = await this.waybillBlockers(shipmentId, trx);

    let workItem: WorkItemRow;
    try {
      [workItem] = await trx
        .insert(wmsTables.outboundBatchWorkItems)
        .values({ batchId, shipmentId, status: 'queued' })
        .returning();
    } catch (error) {
      if (this.isActiveWorkItemUniqueViolation(error)) {
        throw this.conflict(
          'SHIPMENT_ACTIVE_WORK_ITEM',
          `Shipment ${shipmentId} already belongs to an active batch work item`,
        );
      }
      throw error;
    }
    const lines = aggregate.lines.map((line) => ({ id: line.id, skuId: line.skuId, qty: line.qty }));
    const plan = await this.boxes.planJoin({ warehouseId: batch.warehouseId, workItemId: workItem.id, lines }, trx);
    const blockers: StartBlocker[] = [
      ...plan.shortages.map((shortage) => ({
        shipmentId,
        reason: shortage.reason,
        shipmentLineId: shortage.shipmentLineId,
        skuId: shortage.skuId,
        requiredQty: shortage.requiredQty,
        shortQty: shortage.shortQty,
        detail: null,
      })),
      ...waybillBlockers,
    ];
    // 전부 아니면 전무(스펙 §7-5): 여기서 던지면 명령 트랜잭션이 작업 항목까지 되돌린다.
    if (blockers.length) throw joinBlocked(shipmentId, await describeStartBlockers(trx, blockers));
    await this.boxes.applyJoin(
      { session, batchId, actorId: actor.id, operationId: commandRequestId, plan, lines },
      trx,
    );
    await this.auditCommand(trx, actor, 'outbound_batch.shipment.join', workItem.id, {
      commandRequestId,
      batchId,
      shipmentId,
      sessionId: session.id,
      allocatedQty: plan.handIns.reduce((total, draft) => total + draft.qty, 0),
    });
    return {
      response: { operationId: commandRequestId, workItem: this.workItemResponse(workItem) },
      resourceType: 'outbound_batch_work_item',
      resourceId: workItem.id,
    };
  }

  async excludeShipment(
    batchId: string,
    shipmentId: string,
    dto: ExcludeShipmentFromBatchDto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
  ): Promise<OutboundBatchCommandResponseDto> {
    this.workflowGate.assertV2MutationAllowed('outbound_batch.shipment.exclude');
    if (!dto.reason?.trim()) throw new BadRequestException('reason is required');
    const response = await this.commands.execute(
      {
        commandType: 'outbound_batch.shipment.exclude',
        idempotencyKey,
        canonicalRequest: {
          actorId: actor.id,
          batchId,
          shipmentId,
          reason: dto.reason.trim(),
          ...(dto.voidWaybill ? { voidWaybill: true } : {}),
        },
      },
      async (trx, commandRequestId) => {
        const aggregate = await this.lockEligibilityAggregate(shipmentId, trx);
        const [batch] = await trx
          .select({ id: wmsTables.outboundBatches.id, startedAt: wmsTables.outboundBatches.startedAt })
          .from(wmsTables.outboundBatches)
          .where(eq(wmsTables.outboundBatches.id, batchId))
          .limit(1);
        if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
        const [workItem] = await trx
          .select()
          .from(wmsTables.outboundBatchWorkItems)
          .where(
            and(
              eq(wmsTables.outboundBatchWorkItems.batchId, batchId),
              eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
              inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
            ),
          )
          .limit(1)
          .for('update');
        if (!workItem)
          throw new NotFoundException(`Active work item for shipment ${shipmentId} not found in ${batchId}`);

        if (workItem.waitingOperationId) {
          await this.assertWaitingOperationOwnership(workItem.waitingOperationId, shipmentId, trx);
        }
        if (dto.voidWaybill) {
          await this.waybills.requestWithdrawalVoid(shipmentId, workItem.id, actor.id, trx);
        }

        const reason = dto.reason.trim();
        if (batch.startedAt) {
          // 시작된 배치 — 이탈(스펙 §8). 집은 몫이 있으면 withdrawing 으로 남고, 없으면 이 트랜잭션에서 나간다.
          const outcome = await this.withdrawals.begin(
            {
              batchId,
              shipmentId,
              shipmentStatus: aggregate.shipment.status,
              workItem,
              lines: aggregate.lines.map((line) => ({ id: line.id, skuId: line.skuId })),
              exitTo: 'draft',
              reason,
              waitingOperationId: null,
              actorId: actor.id,
              operationId: commandRequestId,
            },
            trx,
          );
          await this.auditCommand(trx, actor, 'outbound_batch.shipment.withdraw', outcome.workItem.id, {
            commandRequestId,
            batchId,
            shipmentId,
            reason,
            status: outcome.workItem.status,
            handedBackQty: outcome.handedBackQty,
          });
          const response = { operationId: commandRequestId, workItem: this.workItemResponse(outcome.workItem) };
          return { response, resourceType: 'outbound_batch_work_item', resourceId: outcome.workItem.id };
        }
        const blocker = await this.withdrawals.unstartedExitBlocker(aggregate, trx);

        if (blocker) throw this.conflict(blocker.code, blocker.message);

        const excluded = await this.withdrawals.excludeUnstarted(workItem, reason, trx);

        await this.auditCommand(trx, actor, 'outbound_batch.shipment.exclude', excluded.id, {
          commandRequestId,
          batchId,
          shipmentId,
          reason,
          waitingOperationId: excluded.waitingOperationId,
        });
        const response = { operationId: commandRequestId, workItem: this.workItemResponse(excluded) };
        return { response, resourceType: 'outbound_batch_work_item', resourceId: excluded.id };
      },
      tx,
    );
    const handled =
      response.workItem.status === 'excluded' && dto.voidWaybill
        ? await this.waybills.voidAfterWithdrawal(response.workItem.id, tx)
        : false;

    // The exclusion command is durable before a dependent cancellation/consolidation is resumed.
    // Replaying the command retries this exact resume without repeating the membership mutation.
    // 나간(excluded) 박스만 — 빼는 중(withdrawing)이면 아직 배치에 있다. canceled 로 나간 박스의 취소는 이미 완료돼 있어 재개가 곧 돌아온다.
    if (!handled && response.workItem.status === 'excluded' && response.workItem.waitingOperationId) {
      await this.resumeWaitingOperation(response.workItem.waitingOperationId, shipmentId, tx);
    }
    return response;
  }

  /**
   * `putDownOwnOtherBox` — 같은 작업자가 이미 다른 박스의 피커 점유를 갖고 있으면 거절하는 대신 그 박스의 리스를
   * 지금 끝낸다(15분이 지난 것과 같은 상태 — 상태·작업자·찍은 수량은 그대로). 단순출고가 쓴다: 스테이션은 박스를
   * «내려놓고» 다른 송장을 찍는다(스테이션 UI 스펙 U13). 일반 v2 점유·관리자 인계는 지금처럼 거절한다.
   */
  claimPicker(
    workItemId: string,
    dto: ClaimBatchWorkItemDto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
    options: { putDownOwnOtherBox?: boolean } = {},
  ): Promise<OutboundBatchCommandResponseDto> {
    return this.claim('picker', workItemId, dto, idempotencyKey, actor, tx, options.putDownOwnOtherBox === true);
  }

  claimPacker(
    workItemId: string,
    dto: ClaimBatchWorkItemDto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
  ): Promise<OutboundBatchCommandResponseDto> {
    return this.claim('packer', workItemId, dto, idempotencyKey, actor, tx);
  }

  async handoff(
    workItemId: string,
    dto: HandoffBatchWorkItemDto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
  ): Promise<OutboundBatchCommandResponseDto> {
    this.workflowGate.assertV2MutationAllowed('outbound_batch.work_item.handoff');
    if (!this.supervises(actor)) {
      throw new ForbiddenException('Only logistics_manager or master may name a handoff target');
    }
    if (!dto.reason?.trim()) throw new BadRequestException('reason is required');
    return this.commands.execute(
      {
        commandType: `outbound_batch.work_item.${dto.claimType}.handoff`,
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, workItemId, ...dto, reason: dto.reason.trim() },
      },
      async (trx, commandRequestId) => {
        await trx.execute(
          sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${dto.claimType}:${dto.targetWorkerId}`}, 0))`,
        );
        const item = await this.loadWorkItem(workItemId, trx);
        this.assertLeaseVersion(item, dto.expectedLeaseVersion);
        const expectedStatus = dto.claimType === 'picker' ? 'picking' : 'packing';
        const owner = dto.claimType === 'picker' ? item.pickerId : item.packerId;
        if (item.status !== expectedStatus || !owner) {
          throw this.conflict(
            'WORK_ITEM_CLAIM_NOT_ACTIVE',
            `Work item ${workItemId} has no active ${dto.claimType} claim to hand off`,
          );
        }
        const now = await this.databaseNow(trx);
        await this.assertActorHasNoOtherActiveClaim(dto.claimType, dto.targetWorkerId, workItemId, trx);
        const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
        const updates =
          dto.claimType === 'picker'
            ? {
                pickerId: dto.targetWorkerId,
                pickerClaimedAt: now,
                pickerReleasedAt: null,
              }
            : {
                packerId: dto.targetWorkerId,
                packerClaimedAt: now,
                packerReleasedAt: null,
              };
        const [handedOff] = await trx
          .update(wmsTables.outboundBatchWorkItems)
          .set({
            ...updates,
            handedOffAt: now,
            leaseExpiresAt,
            leaseVersion: item.leaseVersion + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(wmsTables.outboundBatchWorkItems.id, item.id),
              eq(wmsTables.outboundBatchWorkItems.status, expectedStatus),
              eq(wmsTables.outboundBatchWorkItems.leaseVersion, dto.expectedLeaseVersion),
              dto.claimType === 'picker'
                ? eq(wmsTables.outboundBatchWorkItems.pickerId, owner)
                : eq(wmsTables.outboundBatchWorkItems.packerId, owner),
            ),
          )
          .returning();
        if (!handedOff) throw this.staleLease(workItemId);

        await this.auditCommand(trx, actor, 'outbound_batch.work_item.handoff', handedOff.id, {
          commandRequestId,
          claimType: dto.claimType,
          fromWorkerId: owner,
          targetWorkerId: dto.targetWorkerId,
          reason: dto.reason.trim(),
          leaseVersion: handedOff.leaseVersion,
        });
        const response = { operationId: commandRequestId, workItem: this.workItemResponse(handedOff) };
        return { response, resourceType: 'outbound_batch_work_item', resourceId: handedOff.id };
      },
      tx,
    );
  }

  async getEligibleShipments(batchId: string, tx?: DbTx): Promise<EligibleShipmentResponseDto[]> {
    return this.dbService.run(async (trx) => {
      const [batch] = await trx
        .select()
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, batchId))
        .limit(1);
      if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
      // 추가 명령이 거절할 끝난 배치에는 후보를 주지 않는다(같은 파생 상태로 판정).
      const workItems = await trx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId));
      const status = this.derivedBatchStatus(batch, workItems);
      if (status === 'completed' || status === 'canceled') return [];
      const candidates = await trx
        .select({ id: wmsTables.shipments.id })
        .from(wmsTables.shipments)
        .where(
          and(
            eq(wmsTables.shipments.warehouseId, batch.warehouseId),
            eq(wmsTables.shipments.status, 'planned'),
            sql`NOT EXISTS (
              SELECT 1 FROM outbound_batch_work_items wi
               WHERE wi.shipment_id = ${wmsTables.shipments.id}
                 AND wi.status NOT IN ('completed', 'excluded')
            )`,
          ),
        )
        .orderBy(asc(wmsTables.shipments.createdAt));

      const result: Omit<EligibleShipmentResponseDto, 'displayOrderNo' | 'itemSummary'>[] = [];
      for (const candidate of candidates) {
        try {
          const aggregate = await this.loadEligibilityAggregate(candidate.id, trx);
          const eligible = await this.assertEligible(batch, aggregate, trx, false);
          result.push({
            shipmentId: aggregate.shipment.id,
            warehouseId: warehouseIdOf(aggregate.shipment),
            shippingProfileId: aggregate.shipment.shippingProfileId!,
            manifestVersion: aggregate.shipment.manifestVersion,
            reservationVersion: aggregate.shipment.reservationVersion,
            recipientHash: canonicalFulfillmentRequestHash(aggregate.shipment.recipientSnapshot),
            totalItems: aggregate.lines.length,
            totalQty: aggregate.lines.reduce((total, line) => total + line.qty, 0),
            waybillId: eligible.waybillId,
            trackingNo: eligible.trackingNo,
          });
        } catch (error) {
          if (
            error instanceof BadRequestException ||
            error instanceof ConflictException ||
            error instanceof NotFoundException ||
            // WaybillService.assertDispatchable (플랜3) 은 @app/shared 의 도메인 예외를 던진다(Nest 예외가 아님) —
            // 후보 shipment 가 아직 dispatchable 하지 않을 뿐이므로 eligible 목록에서 조용히 제외한다.
            error instanceof ApplicationException
          ) {
            continue;
          }
          throw error;
        }
      }
      return withShipmentLabels(trx, result);
    }, tx);
  }

  /** 「이 배치에 넣기」의 찾기(스펙 §7). 조회 전용 — 판정은 합류 명령이 잠금 아래에서 다시 한다. */
  async findJoinCandidates(batchId: string, code: string, tx?: DbTx): Promise<JoinCandidateResponseDto[]> {
    return this.dbService.run(async (trx) => {
      const [batch] = await trx
        .select()
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, batchId))
        .limit(1);
      if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
      const ids = await findShipmentIdsByCode(trx, batch.warehouseId, code);
      const result: JoinCandidateResponseDto[] = [];
      for (const shipmentId of ids) {
        let aggregate: EligibilityAggregate;
        try {
          aggregate = await this.loadEligibilityAggregate(shipmentId, trx);
        } catch (error) {
          if (error instanceof NotFoundException) continue;
          throw error;
        }
        // 이미 이 배치에 들어 있다 — 합류는 됐는데 응답을 잃은 재시도다. 일반 SHIPMENT_ACTIVE_WORK_ITEM(«다른 배치»)보다
        // 먼저 본다: 앱은 이 코드면 합류를 건너뛰고 송장 출력으로 간다.
        const [inThisBatch] = await trx
          .select({ id: wmsTables.outboundBatchWorkItems.id, status: wmsTables.outboundBatchWorkItems.status })
          .from(wmsTables.outboundBatchWorkItems)
          .where(
            and(
              eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
              eq(wmsTables.outboundBatchWorkItems.batchId, batch.id),
              inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
            ),
          )
          .limit(1);
        // 빼는 중인 박스는 합류 재시도가 아니다 — 그 박스에 송장을 뽑으면 I4 로 거절된다(정한 것 17).
        const issue = inThisBatch
          ? inThisBatch.status === 'withdrawing'
            ? 'SHIPMENT_WITHDRAWING'
            : 'ALREADY_IN_THIS_BATCH'
          : await this.rejectionCode(() => this.assertJoinableBox(batch, aggregate, trx, false));
        const [waybill] = await trx
          .select()
          .from(wmsTables.waybills)
          .where(
            and(
              eq(wmsTables.waybills.shipmentId, shipmentId),
              notInArray(wmsTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
            ),
          )
          .limit(1);
        const waybillIssue = waybill
          ? await this.rejectionCode(async () => {
              await this.waybills.assertDispatchable(shipmentId, trx);
            })
          : null;
        const lines = await trx
          .select({ skuCode: wmsTables.skus.code, skuName: wmsTables.skus.name, qty: wmsTables.shipmentLines.qty })
          .from(wmsTables.shipmentLines)
          .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
          .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
          .orderBy(asc(wmsTables.shipmentLines.id));
        const orders = await trx
          .selectDistinct({
            displayOrderNo: wmsTables.salesOrders.displayOrderNo,
            channelOrderId: wmsTables.salesOrders.channelOrderId,
          })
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
        result.push({
          shipmentId,
          shipmentStatus: aggregate.shipment.status,
          manifestVersion: aggregate.shipment.manifestVersion,
          orderNos: [...new Set(orders.map((order) => order.displayOrderNo ?? order.channelOrderId))].sort(),
          recipientMasked: maskName(readRecipientName(aggregate.shipment.recipientSnapshot)),
          totalQty: lines.reduce((total, line) => total + line.qty, 0),
          lines,
          waybill: waybill
            ? {
                id: waybill.id,
                trackingNo: waybill.trackingNo,
                status: waybill.status,
                source: waybill.source,
                carrier: waybill.carrier,
                printable: isAppPrintable(waybill),
              }
            : null,
          issue,
          waybillIssue,
        });
      }
      return result;
    }, tx);
  }

  /** 거절이면 그 코드(Nest `response.code` 또는 `CODE:` 메시지 접두어), 통과면 null. 그 밖의 오류는 그대로 샌다. */
  private async rejectionCode(check: () => Promise<unknown>): Promise<string | null> {
    try {
      await check();
      return null;
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof BadRequestException ||
        error instanceof NotFoundException
      ) {
        const body = error.getResponse();
        // `'code' in body` 로 좁힌 뒤 값만 읽는다 — 문자열인지 아래에서 다시 확인한다.
        const code =
          typeof body === 'object' && body !== null && 'code' in body ? (body as { code: unknown }).code : null;
        return typeof code === 'string' ? code : error.message;
      }
      if (error instanceof ApplicationException) return /^([A-Z][A-Z_]+):/.exec(error.message)?.[1] ?? error.message;
      throw error;
    }
  }

  async getWorkItems(batchId: string, tx?: DbTx): Promise<OutboundBatchWorkItemResponseDto[]> {
    return this.dbService.run(async (trx) => {
      const [batch] = await trx
        .select({ id: wmsTables.outboundBatches.id })
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, batchId))
        .limit(1);
      if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
      const rows = await trx
        .select()
        .from(wmsTables.outboundBatchWorkItems)
        .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId))
        .orderBy(asc(wmsTables.outboundBatchWorkItems.createdAt), asc(wmsTables.outboundBatchWorkItems.id));
      return withShipmentLabels(
        trx,
        rows.map((row) => this.workItemResponse(row)),
      );
    }, tx);
  }

  async getBatch(batchId: string, tx?: DbTx): Promise<OutboundBatchV2DetailDto> {
    return this.dbService.run(async (trx) => {
      const [batch] = await trx
        .select()
        .from(wmsTables.outboundBatches)
        .where(eq(wmsTables.outboundBatches.id, batchId))
        .limit(1);
      if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
      const rows = await trx
        .select({ item: wmsTables.outboundBatchWorkItems, lineQty: wmsTables.shipmentLines.qty })
        .from(wmsTables.outboundBatchWorkItems)
        .leftJoin(
          wmsTables.shipmentLines,
          eq(wmsTables.shipmentLines.shipmentId, wmsTables.outboundBatchWorkItems.shipmentId),
        )
        .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId))
        .orderBy(asc(wmsTables.outboundBatchWorkItems.createdAt), asc(wmsTables.outboundBatchWorkItems.id));
      const items = new Map<string, WorkItemRow>();
      let totalItems = 0;
      let totalQty = 0;
      for (const row of rows) {
        items.set(row.item.id, row.item);
        if (row.item.status !== 'excluded' && row.lineQty != null) {
          totalItems += 1;
          totalQty += row.lineQty;
        }
      }
      const workItems = [...items.values()];
      const [warehouse, inventorySession] = await Promise.all([
        trx
          .select({
            id: wmsTables.warehouses.id,
            name: wmsTables.warehouses.name,
            supportedPickingStrategies: wmsTables.warehouses.supportedPickingStrategies,
          })
          .from(wmsTables.warehouses)
          .where(eq(wmsTables.warehouses.id, batch.warehouseId))
          .limit(1)
          .then((found) => found[0]),
        trx
          .select()
          .from(wmsTables.batchInventorySessions)
          .where(
            and(
              eq(wmsTables.batchInventorySessions.batchId, batchId),
              inArray(wmsTables.batchInventorySessions.status, ['active', 'recovery_required']),
            ),
          )
          .limit(1)
          .then((found) => found[0]),
      ]);
      if (!warehouse) throw new NotFoundException(`Warehouse ${batch.warehouseId} not found`);
      const allocations = batch.startedAt
        ? await trx
            .select({ allocation: wmsTables.pickingSourceAllocations, skuId: wmsTables.shipmentLines.skuId })
            .from(wmsTables.pickingSourceAllocations)
            .innerJoin(
              wmsTables.outboundBatchWorkItems,
              eq(wmsTables.outboundBatchWorkItems.id, wmsTables.pickingSourceAllocations.workItemId),
            )
            .innerJoin(
              wmsTables.shipmentLines,
              eq(wmsTables.shipmentLines.id, wmsTables.pickingSourceAllocations.shipmentLineId),
            )
            .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId))
            .orderBy(
              asc(wmsTables.pickingSourceAllocations.shipmentLineId),
              asc(wmsTables.pickingSourceAllocations.sourceLocationId),
            )
        : [];
      const balances = inventorySession
        ? await trx
            .select()
            .from(wmsTables.batchInventorySessionBalances)
            .where(eq(wmsTables.batchInventorySessionBalances.sessionId, inventorySession.id))
            .orderBy(asc(wmsTables.batchInventorySessionBalances.id))
        : [];
      const toteAssignments: Array<{
        assignment: typeof wmsTables.shipmentToteAssignments.$inferSelect;
        toteBarcode: string;
        toteStatus: typeof wmsTables.totes.$inferSelect.status;
      }> = workItems.length
        ? await trx
            .select({
              assignment: wmsTables.shipmentToteAssignments,
              toteBarcode: wmsTables.totes.barcode,
              toteStatus: wmsTables.totes.status,
            })
            .from(wmsTables.shipmentToteAssignments)
            .innerJoin(wmsTables.totes, eq(wmsTables.totes.id, wmsTables.shipmentToteAssignments.toteId))
            .where(
              inArray(
                wmsTables.shipmentToteAssignments.shipmentId,
                workItems.map((item) => item.shipmentId),
              ),
            )
            .orderBy(asc(wmsTables.shipmentToteAssignments.assignedAt))
        : [];
      return {
        id: batch.id,
        batchNumber: batch.batchNumber,
        name: batch.name ?? '',
        warehouseId: batch.warehouseId,
        pickingMethod: batch.pickingMethod,
        cartCapacity: batch.cartCapacity,
        status: this.derivedBatchStatus(batch, workItems),
        totalItems,
        totalQty,
        scheduledPickingAt: batch.scheduledPickingAt ?? undefined,
        startedAt: batch.startedAt ?? undefined,
        completedAt: batch.completedAt ?? undefined,
        workItems: await withBoxFacts(
          trx,
          await withShipmentLabels(
            trx,
            await withScanRejections(
              trx,
              await withPendingCancellations(
                trx,
                workItems.map((row) => this.workItemResponse(row)),
              ),
            ),
          ),
        ),
        warehouse: {
          ...warehouse,
          supportedPickingStrategies: warehouse.supportedPickingStrategies ?? [],
        },
        picking: batch.startedAt
          ? {
              strategy: STRATEGY_BY_PICKING_METHOD[batch.pickingMethod],
              startedAt: batch.startedAt,
              allocations: allocations.map(({ allocation, skuId }) => ({
                id: allocation.id,
                // 시작된 배치의 배정은 전부 작업 항목에 매달려 들어간다(시작·합류). 컬럼 NOT NULL 은 ADR-0041 contract 단계(S1 스펙 §11 PR 2).
                workItemId: allocation.workItemId!,
                shipmentLineId: allocation.shipmentLineId,
                skuId,
                sourceLocationId: allocation.sourceLocationId,
                qty: allocation.qty,
                sourceStockVersion: allocation.sourceStockVersion,
                createdAt: allocation.createdAt,
              })),
            }
          : null,
        inventorySession: inventorySession ? { ...inventorySession, balances } : null,
        toteAssignments: toteAssignments.map(({ assignment, toteBarcode, toteStatus }) => ({
          ...assignment,
          toteBarcode,
          toteStatus,
        })),
      };
    }, tx);
  }

  async listBatches(
    filters: { warehouseId?: string; status?: string; createdFrom?: Date; createdTo?: Date },
    tx?: DbTx,
  ): Promise<OutboundBatchV2ListItemDto[]> {
    return this.dbService.run(async (trx) => {
      const batches = await trx
        .select()
        .from(wmsTables.outboundBatches)
        .where(
          and(
            filters.warehouseId ? eq(wmsTables.outboundBatches.warehouseId, filters.warehouseId) : undefined,
            filters.createdFrom ? gte(wmsTables.outboundBatches.createdAt, filters.createdFrom) : undefined,
            filters.createdTo ? lt(wmsTables.outboundBatches.createdAt, filters.createdTo) : undefined,
          ),
        )
        .orderBy(desc(wmsTables.outboundBatches.createdAt), desc(wmsTables.outboundBatches.id));
      if (!batches.length) return [];

      const workloadRows = await trx
        .select({ item: wmsTables.outboundBatchWorkItems, lineQty: wmsTables.shipmentLines.qty })
        .from(wmsTables.outboundBatchWorkItems)
        .leftJoin(
          wmsTables.shipmentLines,
          eq(wmsTables.shipmentLines.shipmentId, wmsTables.outboundBatchWorkItems.shipmentId),
        )
        .where(
          inArray(
            wmsTables.outboundBatchWorkItems.batchId,
            batches.map((batch) => batch.id),
          ),
        )
        .orderBy(
          asc(wmsTables.outboundBatchWorkItems.batchId),
          asc(wmsTables.outboundBatchWorkItems.createdAt),
          asc(wmsTables.outboundBatchWorkItems.id),
          asc(wmsTables.shipmentLines.id),
        );
      const workloadByBatch = new Map<
        string,
        { workItems: Map<string, WorkItemRow>; withdrawing: Set<string>; totalItems: number; totalQty: number }
      >();
      for (const { item, lineQty } of workloadRows) {
        const workload = workloadByBatch.get(item.batchId) ?? {
          workItems: new Map<string, WorkItemRow>(),
          withdrawing: new Set<string>(),
          totalItems: 0,
          totalQty: 0,
        };
        workload.workItems.set(item.id, item);
        if (item.status === 'withdrawing') workload.withdrawing.add(item.id);
        if (item.status !== 'excluded' && lineQty != null) {
          workload.totalItems += 1;
          workload.totalQty += lineQty;
        }
        workloadByBatch.set(item.batchId, workload);
      }

      return batches
        .map((batch) => {
          const workload = workloadByBatch.get(batch.id);
          const workItems = [...(workload?.workItems.values() ?? [])];
          const statusCounts: OutboundBatchStatusCountsDto = {};
          for (const item of workItems) {
            statusCounts[item.status] = (statusCounts[item.status] ?? 0) + 1;
          }

          return {
            id: batch.id,
            batchNumber: batch.batchNumber,
            name: batch.name ?? '',
            warehouseId: batch.warehouseId,
            status: this.derivedBatchStatus(batch, workItems),
            pickingMethod: batch.pickingMethod,
            cartCapacity: batch.cartCapacity,
            totalItems: workload?.totalItems ?? 0,
            totalBoxes: workItems.filter((item) => item.status !== 'excluded').length,
            totalQty: workload?.totalQty ?? 0,
            withdrawingItems: workload?.withdrawing.size ?? 0,
            statusCounts,
            scheduledPickingAt: batch.scheduledPickingAt,
            startedAt: batch.startedAt,
            createdAt: batch.createdAt,
          };
        })
        .filter((batch) => !filters.status || batch.status === filters.status);
    }, tx);
  }

  private async claim(
    claimType: 'picker' | 'packer',
    workItemId: string,
    dto: ClaimBatchWorkItemDto,
    idempotencyKey: string,
    actor: OutboundBatchActor,
    tx?: DbTx,
    putDownOwnOtherBox = false,
  ): Promise<OutboundBatchCommandResponseDto> {
    this.workflowGate.assertV2MutationAllowed(`outbound_batch.work_item.${claimType}.claim`);
    return this.commands.execute(
      {
        commandType: `outbound_batch.work_item.${claimType}.claim`,
        idempotencyKey,
        canonicalRequest: {
          actorId: actor.id,
          workItemId,
          expectedLeaseVersion: dto.expectedLeaseVersion,
          // 켠 경우에만 싣는다 — 기존 요청의 정규형(멱등 비교)을 바꾸지 않는다.
          ...(putDownOwnOtherBox ? { putDownOwnOtherBox } : {}),
        },
      },
      async (trx, commandRequestId) => {
        // Prevent one actor from racing claims on separate work items in separate transactions.
        await trx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${claimType}:${actor.id}`}, 0))`);
        const item = await this.loadWorkItem(workItemId, trx);
        this.assertLeaseVersion(item, dto.expectedLeaseVersion);
        const now = await this.databaseNow(trx);
        if (putDownOwnOtherBox && claimType === 'picker') {
          await this.expireOwnOtherPickerLeases(actor.id, workItemId, now, trx);
        }
        await this.assertActorHasNoOtherActiveClaim(claimType, actor.id, workItemId, trx);
        this.assertClaimable(claimType, item, actor.id, now);

        const leaseExpiresAt = new Date(now.getTime() + LEASE_MS);
        const expectedStatus: Array<WorkItemRow['status']> =
          claimType === 'picker' ? ['queued', 'picking'] : ['ready_to_pack', 'packing'];
        const updates =
          claimType === 'picker'
            ? {
                status: 'picking' as const,
                pickerId: actor.id,
                pickerClaimedAt: now,
                pickerReleasedAt: null,
                packerId: null,
                packerClaimedAt: null,
                packerReleasedAt: null,
              }
            : {
                status: 'packing' as const,
                pickerReleasedAt: item.pickerReleasedAt ?? now,
                packerId: actor.id,
                packerClaimedAt: now,
                packerReleasedAt: null,
              };
        const ownerPredicate =
          claimType === 'picker'
            ? sql`(${wmsTables.outboundBatchWorkItems.status} = 'queued'
                  OR ${wmsTables.outboundBatchWorkItems.pickerId} = ${actor.id}::uuid
                  OR ${wmsTables.outboundBatchWorkItems.leaseExpiresAt} <= CURRENT_TIMESTAMP)`
            : sql`(${wmsTables.outboundBatchWorkItems.status} = 'ready_to_pack'
                  OR ${wmsTables.outboundBatchWorkItems.packerId} = ${actor.id}::uuid
                  OR ${wmsTables.outboundBatchWorkItems.leaseExpiresAt} <= CURRENT_TIMESTAMP)`;
        const [claimed] = await trx
          .update(wmsTables.outboundBatchWorkItems)
          .set({
            ...updates,
            leaseExpiresAt,
            leaseVersion: item.leaseVersion + 1,
            updatedAt: now,
          })
          .where(
            and(
              eq(wmsTables.outboundBatchWorkItems.id, item.id),
              eq(wmsTables.outboundBatchWorkItems.leaseVersion, dto.expectedLeaseVersion),
              inArray(wmsTables.outboundBatchWorkItems.status, expectedStatus),
              ownerPredicate,
            ),
          )
          .returning();
        if (!claimed) throw this.staleLease(workItemId);

        await this.auditCommand(trx, actor, `outbound_batch.work_item.${claimType}.claim`, claimed.id, {
          commandRequestId,
          workerId: actor.id,
          previousWorkerId: claimType === 'picker' ? item.pickerId : item.packerId,
          previousLeaseExpiresAt: item.leaseExpiresAt,
          reclaimed:
            Boolean(claimType === 'picker' ? item.pickerId : item.packerId) &&
            (claimType === 'picker' ? item.pickerId : item.packerId) !== actor.id,
          leaseVersion: claimed.leaseVersion,
          leaseExpiresAt,
        });
        const response = { operationId: commandRequestId, workItem: this.workItemResponse(claimed) };
        return { response, resourceType: 'outbound_batch_work_item', resourceId: claimed.id };
      },
      tx,
    );
  }

  private async lockOpenBatch(batchId: string, tx: DbTx): Promise<BatchRow> {
    const [batch] = await tx
      .select()
      .from(wmsTables.outboundBatches)
      .where(eq(wmsTables.outboundBatches.id, batchId))
      .limit(1)
      .for('update');
    if (!batch) throw new NotFoundException(`Outbound batch ${batchId} not found`);
    // 잠금을 기다리는 사이 시작됐다 — 합류하지 않고 재시도시킨다. 배치 행을 잠근 «바로 다음», 작업 항목을 잠그기 «전»
    // 에 본다: 배치 행 FOR UPDATE 를 쥔 채 작업 항목·세션을 더 기다리면 교착한다 — 동시 합류는 세션을 쥔 채 작업 항목
    // INSERT 의 FK 검사로 배치 행에 암묵 FOR KEY SHARE 를 걸고, 발송은 작업 항목을 쥔 채 세션을 기다리며, 두 번째 시작은
    // 불변식 검사기에서 세션을 잡은 뒤 배치 행을 잠근다. 재시도는 peek 갈래(세션 → 배치 FK 방향 하나)로 합류한다.
    if (batch.startedAt) {
      throw this.conflict(
        'OUTBOUND_BATCH_STARTED_RETRY',
        `Batch ${batchId} started while adding; retry to join the running batch`,
      );
    }
    // Lock only active rows before deriving status. Terminal historical rows are immutable;
    // locking them can deadlock two concurrent re-adds that each already hold a different
    // excluded shipment component lock. A concurrent active-to-terminal transition is waited
    // on here, then the plain re-read below observes its committed terminal state.
    await tx
      .select({ id: wmsTables.outboundBatchWorkItems.id })
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.batchId, batchId),
          inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
        ),
      )
      .orderBy(asc(wmsTables.outboundBatchWorkItems.id))
      .for('update');
    const workItems = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.batchId, batchId))
      .orderBy(asc(wmsTables.outboundBatchWorkItems.id));
    const status = this.derivedBatchStatus(batch, workItems);
    if (status === 'completed' || status === 'canceled') {
      throw this.conflict('BATCH_NOT_JOINABLE', `Batch ${batchId} is ${status}`);
    }
    return batch;
  }

  /**
   * multi_order(pick_to_tote) 배치는 카트에 달린 바구니 하나가 송장 하나다.
   * 정원을 넘겨 짠 배치는 현장에 나간 뒤에는 고칠 수 없으므로 여기서 막는다.
   */
  private async assertCartCapacity(batch: BatchRow, tx: DbTx): Promise<void> {
    if (batch.pickingMethod !== 'multi_order' || batch.cartCapacity === null) return;
    const [row] = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.batchId, batch.id),
          inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
        ),
      );
    if ((row?.count ?? 0) >= batch.cartCapacity) {
      throw this.conflict(
        'OUTBOUND_BATCH_CART_CAPACITY_EXCEEDED',
        `Batch ${batch.id} already holds ${row?.count ?? 0} shipments for ${batch.cartCapacity} cart baskets`,
      );
    }
  }

  private async assertNoActiveWorkItem(shipmentId: string, tx: DbTx): Promise<void> {
    const [activeWorkItem] = await tx
      .select({ id: wmsTables.outboundBatchWorkItems.id })
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
          inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
        ),
      )
      .limit(1);
    if (activeWorkItem) {
      throw this.conflict(
        'SHIPMENT_ACTIVE_WORK_ITEM',
        `Shipment ${shipmentId} already belongs to active work item ${activeWorkItem.id}`,
      );
    }
  }

  private async lockEligibilityAggregate(shipmentId: string, tx: DbTx): Promise<EligibilityAggregate> {
    const optimistic = await this.loadEligibilityAggregate(shipmentId, tx);
    await this.invariant.assertFulfillmentOrders(optimistic.fulfillmentOrderIds, tx);
    const locked = await this.loadEligibilityAggregate(shipmentId, tx);
    const signature = (aggregate: EligibilityAggregate) =>
      aggregate.lines.map((line) => `${line.id}:${line.fulfillmentOrderId}`).join(',');
    if (signature(optimistic) !== signature(locked)) {
      throw this.conflict('SHIPMENT_COMPONENT_CHANGED_RETRY', 'Shipment component changed while acquiring locks');
    }
    return locked;
  }

  private async loadEligibilityAggregate(shipmentId: string, tx: DbTx): Promise<EligibilityAggregate> {
    const [shipment] = await tx
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, shipmentId))
      .limit(1);
    if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
    const lines = await tx
      .select({
        id: wmsTables.shipmentLines.id,
        fulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
        skuId: wmsTables.shipmentLines.skuId,
        qty: wmsTables.shipmentLines.qty,
        reservedQty: wmsTables.shipmentLines.reservedQty,
        inspectedQty: wmsTables.shipmentLines.inspectedQty,
        fulfillmentMode: wmsTables.fulfillmentOrders.fulfillmentMode,
        stockType: wmsTables.skus.stockType,
      })
      .from(wmsTables.shipmentLines)
      .innerJoin(
        wmsTables.fulfillmentOrderItems,
        eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
      )
      .innerJoin(
        wmsTables.fulfillmentOrders,
        eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
      )
      .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
      .where(eq(wmsTables.shipmentLines.shipmentId, shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id));
    if (!lines.length) throw new NotFoundException(`Shipment ${shipmentId} has no lines`);
    return { shipment, lines, fulfillmentOrderIds: uniqueSorted(lines.map((line) => line.fulfillmentOrderId)) };
  }

  private async assertEligible(
    batch: BatchRow,
    aggregate: EligibilityAggregate,
    tx: DbTx,
    lockExecutionInputs = true,
  ): Promise<{ waybillId: string; trackingNo: string }> {
    await this.assertJoinableBox(batch, aggregate, tx, lockExecutionInputs);
    // assertFulfillmentOrders locked invoice rows before this validation, closing the add-vs-void TOCTOU window.
    const waybill = await this.waybills.assertDispatchable(aggregate.shipment.id, tx);
    return { waybillId: waybill.id, trackingNo: waybill.trackingNo ?? '' };
  }

  /** 합류의 송장 사유 — 막지 않고 모은다. 인증·SQL 오류는 그대로 샌다. */
  private async waybillBlockers(shipmentId: string, tx: DbTx): Promise<StartBlocker[]> {
    try {
      await this.waybills.assertDispatchable(shipmentId, tx);
      return [];
    } catch (error) {
      if (!(error instanceof ConflictError)) throw error;
      return [dispatchBlocker(shipmentId, error)];
    }
  }

  /** 송장을 뺀 박스 조건 — 시작 전 추가·합류·합류 후보 조회가 같이 쓴다. */
  private async assertJoinableBox(
    batch: BatchRow,
    aggregate: EligibilityAggregate,
    tx: DbTx,
    lockExecutionInputs = true,
  ): Promise<void> {
    const shipment = aggregate.shipment;
    warehouseIdOf(shipment);
    const held = (await loadHeldShipmentIds(tx, [shipment.id])).get(shipment.id);
    if (held) {
      throw this.conflict(
        'SHIPMENT_STOCK_HOLD',
        `Shipment ${shipment.id} is ${held === 'excluded' ? 'excluded from allocation' : 'on shipping hold'}`,
      );
    }
    if (shipment.status !== 'planned') {
      throw this.conflict('SHIPMENT_NOT_PLANNED', `Shipment ${shipment.id} must be Planned before batching`);
    }
    if (shipment.warehouseId !== batch.warehouseId) {
      throw this.conflict('SHIPMENT_WRONG_WAREHOUSE', `Shipment ${shipment.id} belongs to another warehouse`);
    }
    // T 에 이미 planned 였던 셀메이트 상자도 배치로 나가지 않는다 — 추가·합류·후보 목록이 모두 이 판정을 지난다(#1412)
    if ((await loadNotOursShipmentIds(tx, [shipment.id])).has(shipment.id)) {
      throw this.conflict(
        'SHIPMENT_HANDED_OVER_TO_SELLMATE',
        `Shipment ${shipment.id} belongs to an order Sellmate ships`,
      );
    }
    if (!shipment.shippingProfileId) {
      throw this.conflict('SHIPMENT_PROFILE_REQUIRED', `Shipment ${shipment.id} has no shipping profile`);
    }
    this.assertRecipientComplete(shipment.recipientSnapshot);
    if (aggregate.lines.some((line) => line.stockType === 'drop_shipped' || line.reservedQty !== line.qty)) {
      throw this.conflict(
        'SHIPMENT_NOT_FULLY_RESERVED_PHYSICAL',
        `Shipment ${shipment.id} must contain only fully reserved physical lines`,
      );
    }

    const profileQuery = tx
      .select()
      .from(wmsTables.deliveryProfiles)
      .where(eq(wmsTables.deliveryProfiles.id, shipment.shippingProfileId))
      .limit(1);
    const [profile] = await (lockExecutionInputs ? profileQuery.for('update') : profileQuery);
    if (!profile) throw new NotFoundException(`Shipping profile ${shipment.shippingProfileId} not found`);
    const modes = uniqueSorted(aggregate.lines.map((line) => line.fulfillmentMode ?? 'in_house'));
    if (
      !profile.supportedFulfillmentModes ||
      modes.some((mode) => !profile.supportedFulfillmentModes!.includes(mode as never))
    ) {
      throw this.conflict('SHIPMENT_PROFILE_INCOMPATIBLE', 'Shipping profile does not support fulfillment mode');
    }
    this.assertProfileComplete(profile);
    const skuIds = uniqueSorted(aggregate.lines.map((line) => line.skuId));
    const skuQuery = tx
      .select({
        id: wmsTables.skus.id,
        stockType: wmsTables.skus.stockType,
        deliveryProfileId: wmsTables.skus.deliveryProfileId,
      })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, skuIds))
      .orderBy(asc(wmsTables.skus.id));
    const skuRows = await (lockExecutionInputs ? skuQuery.for('update') : skuQuery);
    if (
      skuRows.length !== skuIds.length ||
      skuRows.some((sku) => sku.stockType === 'drop_shipped' || sku.deliveryProfileId !== shipment.shippingProfileId)
    ) {
      throw this.conflict(
        'SHIPMENT_PROFILE_INCOMPATIBLE',
        'Every physical SKU must still use the shipment shipping profile',
      );
    }

    const reservationRows = await tx
      .select({
        shipmentLineId: wmsTables.stockReservations.shipmentLineId,
        skuId: wmsTables.stockReservations.skuId,
        warehouseId: wmsTables.stockReservations.warehouseId,
        quantity: wmsTables.stockReservations.quantity,
      })
      .from(wmsTables.stockReservations)
      .where(
        and(
          inArray(
            wmsTables.stockReservations.shipmentLineId,
            aggregate.lines.map((line) => line.id),
          ),
          eq(wmsTables.stockReservations.status, 'confirmed'),
          isNull(wmsTables.stockReservations.invalidatedAt),
        ),
      );
    const confirmedByLine = new Map<string, number>();
    const lineById = new Map(aggregate.lines.map((line) => [line.id, line]));
    for (const row of reservationRows) {
      if (row.shipmentLineId) {
        const line = lineById.get(row.shipmentLineId);
        if (!line || row.skuId !== line.skuId || row.warehouseId !== shipment.warehouseId) {
          throw this.conflict(
            'SHIPMENT_RESERVATION_IDENTITY_MISMATCH',
            `Reservation identity does not match shipment line ${row.shipmentLineId}`,
          );
        }
        confirmedByLine.set(row.shipmentLineId, (confirmedByLine.get(row.shipmentLineId) ?? 0) + row.quantity);
      }
    }
    if (aggregate.lines.some((line) => confirmedByLine.get(line.id) !== line.qty)) {
      throw this.conflict(
        'SHIPMENT_NOT_FULLY_RESERVED',
        `Shipment ${shipment.id} does not have confirmed reservations for its full manifest`,
      );
    }

    const [activeWork, attempt] = await Promise.all([
      tx
        .select({ id: wmsTables.outboundBatchWorkItems.id })
        .from(wmsTables.outboundBatchWorkItems)
        .where(
          and(
            eq(wmsTables.outboundBatchWorkItems.shipmentId, shipment.id),
            inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
          ),
        )
        .limit(1),
      tx
        .select({ id: wmsTables.dispatchAttempts.id })
        .from(wmsTables.dispatchAttempts)
        .where(
          and(
            eq(wmsTables.dispatchAttempts.shipmentId, shipment.id),
            ne(wmsTables.dispatchAttempts.status, 'recalled'),
          ),
        )
        .limit(1),
    ]);
    if (activeWork[0]) {
      throw this.conflict('SHIPMENT_ACTIVE_WORK_ITEM', `Shipment ${shipment.id} already has an active work item`);
    }
    if (attempt[0]) {
      throw this.conflict('SHIPMENT_DISPATCH_EXISTS', `Shipment ${shipment.id} already has a dispatch attempt`);
    }
  }

  /** 박스가 배치를 떠난 뒤 그 작업 항목이 기다리던 오퍼레이션을 이어 간다. 되돌림 명령(BoxReturnService)도 draft 로 나간 박스에 대해 커밋 뒤에 부른다. */
  async resumeWaitingOperation(operationId: string, shipmentId: string, tx?: DbTx): Promise<void> {
    return this.dbService.run(async (trx) => {
      const [operation] = await trx
        .select({ type: wmsTables.shipmentOperations.type, status: wmsTables.shipmentOperations.status })
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, operationId))
        .limit(1);
      if (!operation) {
        throw this.conflict('WORK_ITEM_WAITING_OPERATION_MISSING', `Waiting operation ${operationId} does not exist`);
      }
      if (operation.status === 'completed') return;
      if (operation.status !== 'pending') {
        throw this.conflict(
          'WORK_ITEM_WAITING_OPERATION_INVALID',
          `Waiting operation ${operationId} is ${operation.status}`,
        );
      }
      if (operation.type === 'cancel') {
        const [allocated, custody] = await Promise.all([
          this.withdrawals.hasLiveAllocation(shipmentId, trx),
          this.withdrawals.hasUnsettledCustody(shipmentId, trx),
        ]);

        if (allocated || custody) return;

        await this.moduleRef
          .get(ShipmentPlanningService, { strict: false })
          .resumePendingCancellation(operationId, trx);
        return;
      }
      if (operation.type === 'consolidate') {
        await this.moduleRef.get(ConsolidationService, { strict: false }).resumePending(operationId, trx);
        return;
      }
      throw this.conflict(
        'WORK_ITEM_WAITING_OPERATION_UNSUPPORTED',
        `No exact work-item resume handler is registered for ${operation.type}`,
      );
    }, tx);
  }

  private async assertWaitingOperationOwnership(operationId: string, shipmentId: string, tx: DbTx): Promise<void> {
    const [row] = await tx
      .select({
        type: wmsTables.shipmentOperations.type,
        status: wmsTables.shipmentOperations.status,
        shipmentId: wmsTables.shipmentOperationMembers.shipmentId,
      })
      .from(wmsTables.shipmentOperations)
      .innerJoin(
        wmsTables.shipmentOperationMembers,
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, wmsTables.shipmentOperations.id),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      )
      .where(
        and(
          eq(wmsTables.shipmentOperations.id, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
        ),
      )
      .limit(1);
    if (!row || !['cancel', 'consolidate'].includes(row.type) || !['pending', 'completed'].includes(row.status)) {
      throw this.conflict(
        'WORK_ITEM_WAITING_OPERATION_CONFLICT',
        `Work item cannot wait for foreign or unsupported operation ${operationId}`,
      );
    }
  }

  private async loadWorkItem(workItemId: string, tx: DbTx): Promise<WorkItemRow> {
    const [item] = await tx
      .select()
      .from(wmsTables.outboundBatchWorkItems)
      .where(eq(wmsTables.outboundBatchWorkItems.id, workItemId))
      .limit(1);
    if (!item) throw new NotFoundException(`Outbound batch work item ${workItemId} not found`);
    return item;
  }

  private assertClaimable(claimType: 'picker' | 'packer', item: WorkItemRow, actorId: string, dbNow: Date): void {
    const initialStatus = claimType === 'picker' ? 'queued' : 'ready_to_pack';
    const activeStatus = claimType === 'picker' ? 'picking' : 'packing';
    const owner = claimType === 'picker' ? item.pickerId : item.packerId;
    if (item.status === initialStatus) return;
    if (item.status === activeStatus && owner === actorId) return;
    if (
      item.status === activeStatus &&
      owner !== actorId &&
      item.leaseExpiresAt &&
      item.leaseExpiresAt.getTime() <= dbNow.getTime()
    ) {
      return;
    }
    if (item.status === activeStatus && owner !== actorId) {
      throw this.conflict(
        'WORK_ITEM_HANDOFF_REQUIRED',
        `Work item ${item.id} is assigned to another ${claimType}; lease expiry alone cannot transfer custody`,
      );
    }
    throw this.conflict('WORK_ITEM_NOT_CLAIMABLE', `Work item ${item.id} is ${item.status}`);
  }

  /**
   * 이 작업자의 다른 살아 있는 피커 리스를 지금 끝낸다. 리스 버전을 올려 옛 리스로 들고 있던 요청은 CAS 에서 막히고,
   * 그 박스로 돌아오면 `ensurePickerClaim` 이 만료된 자기 점유를 다시 잡는다.
   */
  private async expireOwnOtherPickerLeases(actorId: string, workItemId: string, now: Date, tx: DbTx): Promise<void> {
    await tx
      .update(wmsTables.outboundBatchWorkItems)
      .set({
        leaseExpiresAt: now,
        leaseVersion: sql`${wmsTables.outboundBatchWorkItems.leaseVersion} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          ne(wmsTables.outboundBatchWorkItems.id, workItemId),
          eq(wmsTables.outboundBatchWorkItems.status, 'picking'),
          eq(wmsTables.outboundBatchWorkItems.pickerId, actorId),
          or(
            isNull(wmsTables.outboundBatchWorkItems.leaseExpiresAt),
            sql`${wmsTables.outboundBatchWorkItems.leaseExpiresAt} > CURRENT_TIMESTAMP`,
          ),
        ),
      );
  }

  private async assertActorHasNoOtherActiveClaim(
    claimType: 'picker' | 'packer',
    actorId: string,
    workItemId: string,
    tx: DbTx,
  ): Promise<void> {
    const [other] = await tx
      .select({ id: wmsTables.outboundBatchWorkItems.id })
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          ne(wmsTables.outboundBatchWorkItems.id, workItemId),
          eq(wmsTables.outboundBatchWorkItems.status, claimType === 'picker' ? 'picking' : 'packing'),
          claimType === 'picker'
            ? eq(wmsTables.outboundBatchWorkItems.pickerId, actorId)
            : eq(wmsTables.outboundBatchWorkItems.packerId, actorId),
          or(
            isNull(wmsTables.outboundBatchWorkItems.leaseExpiresAt),
            sql`${wmsTables.outboundBatchWorkItems.leaseExpiresAt} > CURRENT_TIMESTAMP`,
          ),
        ),
      )
      .limit(1);
    if (other) {
      throw this.conflict(
        'WORKER_ACTIVE_CLAIM_EXISTS',
        `Worker ${actorId} already owns active ${claimType} work item ${other.id}`,
      );
    }
  }

  private workItemResponse(item: WorkItemRow): OutboundBatchWorkItemResponseDto {
    return {
      ...item,
      pickerClaim: this.claimState(
        item.status === 'picking',
        item.pickerId,
        item.pickerClaimedAt,
        item.pickerReleasedAt,
        item.leaseExpiresAt,
      ),
      packerClaim: this.claimState(
        item.status === 'packing',
        item.packerId,
        item.packerClaimedAt,
        item.packerReleasedAt,
        item.leaseExpiresAt,
      ),
    };
  }

  private claimState(
    roleActive: boolean,
    workerId: string | null,
    claimedAt: Date | null,
    releasedAt: Date | null,
    leaseExpiresAt: Date | null,
  ) {
    const state = !workerId
      ? ('unclaimed' as const)
      : !roleActive || releasedAt
        ? ('released' as const)
        : !leaseExpiresAt || leaseExpiresAt.getTime() <= Date.now()
          ? ('expired' as const)
          : ('active' as const);
    return { state, workerId, claimedAt, releasedAt, leaseExpiresAt: roleActive ? leaseExpiresAt : null };
  }

  private derivedBatchStatus(batch: BatchRow, items: WorkItemRow[]): 'created' | 'picking' | 'completed' | 'canceled' {
    if (batch.status === 'completed' || batch.status === 'canceled') return batch.status;
    const included = items.filter((item) => item.status !== 'excluded');
    // 시작된 배치의 박스가 모두 빠지면 세션은 반납으로 settled 가 되어 다시 열 수 없다 — «시작 전»으로 보이면 안 된다.
    if (!included.length) return batch.startedAt ? 'canceled' : 'created';
    if (included.every((item) => TERMINAL_FOR_BATCH_STATUSES.includes(item.status as never))) return 'completed';
    if (included.some((item) => item.status !== 'queued')) return 'picking';
    return 'created';
  }

  private assertRecipientComplete(value: unknown): void {
    const recipient = (value ?? {}) as Record<string, unknown>;
    const missing = REQUIRED_RECIPIENT_FIELDS.filter(
      (key) => typeof recipient[key] !== 'string' || !recipient[key].trim(),
    );
    if (missing.length) {
      throw this.conflict('SHIPMENT_RECIPIENT_INCOMPLETE', `Missing recipient fields: ${missing.join(',')}`);
    }
  }

  private assertProfileComplete(profile: typeof wmsTables.deliveryProfiles.$inferSelect): void {
    const snapshots = [profile.senderSnapshot, profile.originAddressSnapshot, profile.returnAddressSnapshot];
    const sender = (profile.senderSnapshot ?? {}) as Record<string, unknown>;
    const senderName = sender.name ?? sender.senderName;
    const senderPhone = sender.phone ?? sender.senderPhone;
    if (
      snapshots.some(
        (snapshot) =>
          !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || Object.keys(snapshot).length === 0,
      ) ||
      typeof senderName !== 'string' ||
      !senderName.trim() ||
      typeof senderPhone !== 'string' ||
      !senderPhone.trim() ||
      !profile.carrierAccountRef?.trim()
    ) {
      throw this.conflict(
        'SHIPMENT_PROFILE_CONFIGURATION_INCOMPLETE',
        'Shipping profile execution snapshots and carrier account are required',
      );
    }
  }

  private assertLeaseVersion(item: WorkItemRow, expected: number): void {
    if (!Number.isSafeInteger(expected) || expected < 0 || item.leaseVersion !== expected) {
      throw this.staleLease(item.id);
    }
  }

  private async databaseNow(tx: DbTx): Promise<Date> {
    const rows = await tx.execute<{ now: Date }>(sql`SELECT CURRENT_TIMESTAMP AS now`);
    const now = (rows as unknown as Array<{ now: Date }>)[0]?.now;
    if (!now) throw new Error('Database clock unavailable');
    return now instanceof Date ? now : new Date(now);
  }

  private async auditCommand(
    tx: DbTx,
    actor: OutboundBatchActor,
    action: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.logUserActionRequired(
      action,
      'fulfillment',
      `${action} applied to ${resourceId}`,
      { userId: actor.id },
      { resourceId, ...metadata },
      tx,
    );
  }

  private isActiveWorkItemUniqueViolation(error: unknown): boolean {
    // drizzle 0.44.x 는 driver 에러를 DrizzleQueryError 로 감싼다 — code/constraint_name 은 .cause 체인에 있다.
    let current: unknown = error;
    for (let depth = 0; current != null && depth < 5; depth += 1) {
      const row = current as { code?: string; constraint_name?: string; constraint?: string; cause?: unknown };
      if (
        row.code === '23505' &&
        (row.constraint_name === 'uq_outbound_work_item_active_shipment' ||
          row.constraint === 'uq_outbound_work_item_active_shipment')
      ) {
        return true;
      }
      current = row.cause;
    }
    return false;
  }

  private staleLease(workItemId: string): ConflictException {
    return this.conflict('WORK_ITEM_STALE_LEASE_VERSION', `Work item ${workItemId} claim version changed`);
  }

  private conflict(code: string, message: string): ConflictException {
    // GlobalExceptionFilter 는 `error` 필드만 코드로 통과시킨다. 빠뜨리면 클라이언트가
    // 전부 'CONFLICT' 로 받는다 (simple-outbound.service.ts:655 와 동일 형태).
    return new ConflictException({ code, error: code, message });
  }
}

/** 현장에서 빠지기를 기다리는 취소 — 작업 항목이 기다리는 오퍼레이션이 그 상자의 대기 취소일 때만 싣는다 */
async function withPendingCancellations<T extends { shipmentId: string; waitingOperationId: string | null }>(
  trx: DbTx,
  rows: T[],
): Promise<(T & { pendingCancellation: PendingCancellation | null })[]> {
  const waiting = rows.filter((row) => row.waitingOperationId);
  const pending = await loadPendingCancellations(
    trx,
    waiting.map((row) => row.shipmentId),
  );
  return rows.map((row) => {
    const found = pending.get(row.shipmentId);
    return {
      ...row,
      pendingCancellation: found && found.operationId === row.waitingOperationId ? found : null,
    };
  });
}

/** 물류앱에서 막힌 상자 — 그 작업 항목에서 남은 거절만 싣는다(다른 배치 시절 기록은 싣지 않는다) */
async function withScanRejections<T extends { id: string; shipmentId: string }>(
  trx: DbTx,
  rows: T[],
): Promise<(T & { scanRejection: OpenScanRejection | null })[]> {
  const open = await loadOpenScanRejections(
    trx,
    rows.map((row) => row.shipmentId),
  );
  return rows.map((row) => {
    const found = open.get(row.shipmentId);
    return { ...row, scanRejection: found && found.workItemId === row.id ? found : null };
  });
}

async function withBoxFacts<T extends { shipmentId: string }>(
  trx: DbTx,
  rows: T[],
): Promise<(T & { totalQty: number; trackingNo: string | null })[]> {
  if (rows.length === 0) return [];
  const shipmentIds = rows.map((row) => row.shipmentId);
  const lines = await trx
    .select({ shipmentId: wmsTables.shipmentLines.shipmentId, qty: wmsTables.shipmentLines.qty })
    .from(wmsTables.shipmentLines)
    .where(inArray(wmsTables.shipmentLines.shipmentId, shipmentIds));
  const waybills = await trx
    .select({ shipmentId: wmsTables.waybills.shipmentId, trackingNo: wmsTables.waybills.trackingNo })
    .from(wmsTables.waybills)
    .where(
      and(
        inArray(wmsTables.waybills.shipmentId, shipmentIds),
        notInArray(wmsTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
        isNotNull(wmsTables.waybills.trackingNo),
      ),
    )
    .orderBy(desc(wmsTables.waybills.createdAt), desc(wmsTables.waybills.id));

  const qtyByShipment = new Map<string, number>();
  for (const line of lines) {
    qtyByShipment.set(line.shipmentId, (qtyByShipment.get(line.shipmentId) ?? 0) + line.qty);
  }

  const trackingByShipment = new Map<string, string>();
  for (const waybill of waybills) {
    if (waybill.trackingNo && !trackingByShipment.has(waybill.shipmentId)) {
      trackingByShipment.set(waybill.shipmentId, waybill.trackingNo);
    }
  }

  return rows.map((row) => ({
    ...row,
    totalQty: qtyByShipment.get(row.shipmentId) ?? 0,
    trackingNo: trackingByShipment.get(row.shipmentId) ?? null,
  }));
}

/** 화면이 상자 id 대신 주문번호와 상품 요약을 보이게 한다 */
async function withShipmentLabels<T extends { shipmentId: string }>(
  trx: DbTx,
  rows: T[],
): Promise<(T & { displayOrderNo: string | null; itemSummary: string })[]> {
  if (rows.length === 0) return [];
  const lines = await trx
    .select({
      shipmentId: wmsTables.shipmentLines.shipmentId,
      displayOrderNo: wmsTables.salesOrders.displayOrderNo,
      channelOrderId: wmsTables.salesOrders.channelOrderId,
      skuName: wmsTables.skus.name,
    })
    .from(wmsTables.shipmentLines)
    .innerJoin(
      wmsTables.fulfillmentOrderItems,
      eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
    )
    .innerJoin(
      wmsTables.fulfillmentOrders,
      eq(wmsTables.fulfillmentOrders.id, wmsTables.fulfillmentOrderItems.fulfillmentOrderId),
    )
    .leftJoin(wmsTables.salesOrders, eq(wmsTables.salesOrders.id, wmsTables.fulfillmentOrders.salesOrderId))
    .innerJoin(wmsTables.skus, eq(wmsTables.skus.id, wmsTables.shipmentLines.skuId))
    .where(
      inArray(
        wmsTables.shipmentLines.shipmentId,
        rows.map((row) => row.shipmentId),
      ),
    )
    .orderBy(asc(wmsTables.shipmentLines.createdAt));
  return rows.map((row) => {
    const own = lines.filter((line) => line.shipmentId === row.shipmentId);
    const order = own.find((line) => line.displayOrderNo ?? line.channelOrderId);
    const names = own.map((line) => line.skuName);
    return {
      ...row,
      displayOrderNo: order?.displayOrderNo ?? order?.channelOrderId ?? null,
      itemSummary: names.length > 1 ? `${names[0]} 외 ${names.length - 1}건` : (names[0] ?? ''),
    };
  });
}
