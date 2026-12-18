import { randomUUID } from 'crypto';
import { transitionShipments } from '../shipment/shipment-lifecycle';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PermissionCheckpoints } from '@app/authorization';
import { DbService, InjectTypedDb } from '@app/db';
import {
  FULFILLMENT_V2_STREAM,
  FulfillmentReopenedPayload,
  SHIPMENT_STREAM,
  ShipmentDispatchRecalledPayload,
} from '@packages/event-contracts/streams';
import { InjectPublisher, PublisherFor } from '@app/events';
import { and, asc, eq, inArray } from 'drizzle-orm';
import { FULFILLMENT_PERMISSION } from '../../../platform/auth/fulfillment-permissions';
import { authzSubjectOf } from '../../../platform/auth/system-actor';
import { InventoryCommandService } from '../../inventory/core/services/inventory-command.service';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  RecallShipmentDispatchDto,
  SHIPMENT_RECALL_REASONS,
  ShipmentRecallActor,
  ShipmentRecallReason,
  ShipmentRecallResponseDto,
} from '../dto/shipment-recall.dto';
import { fulfillmentReopenedOutboxEvent, shipmentDispatchRecalledOutboxEvent } from '../events';
import { WaybillService } from '../waybill/waybill.service';
import { recallSupplierShipment } from '../supplier-shipment/supplier-recall';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { ShipmentReservationService } from './shipment-reservation.service';
import { StockAllocationSettler } from '../stock-allocation/allocation-settler';
import { warehouseIdOf } from '../shipment/shipment-owner';

type RecallIntent = {
  kind: 'shipment_recall';
  operationId: string;
  shipmentId: string;
  dispatchAttemptId: string;
  attemptNo: number;
  expectedManifestVersion: number;
  physicalRecoveryConfirmed: true;
  reason: ShipmentRecallReason;
  actorId: string;
};

type RecallInventoryPort = {
  lockAllocationBoxes(
    changes: readonly { skuId: string; warehouseId: string; delta: number }[],
    tx: DbTx,
  ): Promise<void>;
  reverseShipmentDispatch(
    input: {
      dispatchAttemptId: string;
      reversalJournalId: string;
      recallOperationId: string;
      actorId: string;
      reason: string;
      occurredAt?: Date;
    },
    tx: DbTx,
  ): Promise<{
    reversalJournalId: string;
    sources: Array<{
      dispatchAttemptSourceId: string;
      shipmentLineId: string;
      skuId: string;
      warehouseId: string;
      outboundReworkLocationId: string;
      quantity: number;
      originalEventId: string;
      reversalEventId: string;
    }>;
    affectedSkuIds: string[];
  }>;
};

type RecallReservationPort = {
  lockShipmentGraphForDispatch(shipmentId: string, tx: DbTx): Promise<void>;
  restoreForRecall(
    shipmentId: string,
    attemptId: string,
    operationId: string,
    tx: DbTx,
  ): Promise<{
    restoredQuantity: number;
    reservationIds: string[];
    affectedSkuIds: string[];
  }>;
  finalizeRecallRestoration(shipmentId: string, affectedSkuIds: readonly string[], tx: DbTx): Promise<void>;
};

@Injectable()
export class ShipmentRecallService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly commands: FulfillmentCommandService,
    private readonly waybills: WaybillService,
    @Inject(InventoryCommandService) private readonly inventory: RecallInventoryPort,
    @Inject(ShipmentReservationService) private readonly reservations: RecallReservationPort,
    @InjectPublisher(SHIPMENT_STREAM)
    private readonly shipments: PublisherFor<typeof SHIPMENT_STREAM>,
    @InjectPublisher(FULFILLMENT_V2_STREAM)
    private readonly fulfillmentsV2: PublisherFor<typeof FULFILLMENT_V2_STREAM>,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
    private readonly checkpoints: PermissionCheckpoints,
    /** 입점사 갈래가 커밋 전에 부르는 FO 정합성 판정기(창고는 ShipmentReservationService 가 같은 판정기를 쓴다). */
    private readonly invariant: FulfillmentInvariantService,
    private readonly allocationSettler: StockAllocationSettler,
  ) {}

  async report(
    shipmentId: string,
    dispatchAttemptId: string,
    dto: RecallShipmentDispatchDto,
    idempotencyKey: string,
    actor: ShipmentRecallActor,
  ): Promise<ShipmentRecallResponseDto> {
    this.workflowGate.assertV2MutationAllowed('shipment.dispatch.recall');
    this.assertDto(dto);
    if (dto.dispatchAttemptId !== dispatchAttemptId) {
      throw new BadRequestException('dispatchAttemptId must identify one exact recall attempt');
    }
    this.requirePermission(actor);

    const accepted = await this.commands.execute<ShipmentRecallResponseDto>(
      {
        commandType: 'shipment.dispatch.recall',
        idempotencyKey,
        canonicalRequest: { shipmentId, actorId: actor.id, ...dto },
      },
      async (tx, _commandRequestId, requestHash) => {
        const operationId = randomUUID();
        const initialIntent = {
          kind: 'shipment_recall' as const,
          operationId,
          shipmentId,
          dispatchAttemptId,
          expectedManifestVersion: dto.expectedManifestVersion,
          physicalRecoveryConfirmed: true as const,
          reason: dto.reason,
          actorId: actor.id,
        };
        // N10 — 입점사 상자는 원장·예약·추적 게이트가 없다. 창고 전용 걸음(lockShipmentGraphForDispatch 는
        // 입점사 상자에서 던진다)에 들어가기 전에 가른다. 작업 기록 행은 창고와 같이 쓴다.
        const [owner] = await tx
          .select({ supplierId: wmsTables.shipments.supplierId })
          .from(wmsTables.shipments)
          .where(eq(wmsTables.shipments.id, shipmentId))
          .limit(1);
        if (owner?.supplierId) {
          return this.reportSupplier(tx, {
            operationId,
            initialIntent,
            shipmentId,
            dispatchAttemptId,
            dto,
            idempotencyKey,
            requestHash,
            actor,
          });
        }
        // Canonical order: shared shipment graph first, then durable
        // intent/member, then work/plan/session/custody/totes. A member insert
        // is not lock-free — its shipment FK takes KEY SHARE — so it must
        // follow the FOI -> shipment -> line -> reservation graph order.
        // Otherwise two distinct-key operations can each hold that FK lock
        // while one owns the FOI row, forming FOI -> shipment vs shipment -> FOI.
        await this.reservations.lockShipmentGraphForDispatch(shipmentId, tx);
        await tx.insert(wmsTables.shipmentOperations).values({
          id: operationId,
          type: 'recall',
          status: 'pending',
          operatorId: actor.id,
          reason: dto.reason,
          reasonCode: dto.reason,
          csCaseId: dto.csCaseId ?? null,
          note: dto.note ?? null,
          idempotencyKey,
          requestHash,
          beforeManifestSnapshot: { intent: initialIntent },
        });
        await tx.insert(wmsTables.shipmentOperationMembers).values({
          operationId,
          shipmentId,
          role: 'source',
          beforeManifestVersion: dto.expectedManifestVersion,
        });

        const [shipment] = await tx
          .select()
          .from(wmsTables.shipments)
          .where(eq(wmsTables.shipments.id, shipmentId))
          .limit(1)
          .for('update');
        if (!shipment) throw new NotFoundException(`Shipment ${shipmentId} not found`);
        if (shipment.manifestVersion !== dto.expectedManifestVersion) {
          throw this.conflict('SHIPMENT_RECALL_STALE_MANIFEST', 'Shipment manifest changed');
        }
        if (shipment.status !== 'shipped') {
          throw this.conflict('SHIPMENT_RECALL_NOT_SHIPPED', `Shipment is ${shipment.status}`);
        }

        const [attempt] = await tx
          .select()
          .from(wmsTables.dispatchAttempts)
          .where(eq(wmsTables.dispatchAttempts.id, dispatchAttemptId))
          .limit(1)
          .for('update');
        if (!attempt || attempt.shipmentId !== shipmentId) {
          throw new NotFoundException(`Dispatch attempt ${dispatchAttemptId} not found on shipment ${shipmentId}`);
        }
        if (attempt.status !== 'dispatched') {
          throw this.conflict('SHIPMENT_RECALL_ATTEMPT_NOT_DISPATCHED', `Dispatch attempt is ${attempt.status}`);
        }
        if (!attempt.waybillId || !attempt.stockJournalId || !attempt.dispatchedAt) {
          throw this.conflict(
            'SHIPMENT_RECALL_ATTEMPT_INCOMPLETE',
            'Dispatch attempt lacks immutable dispatch evidence',
          );
        }
        if (attempt.carrierAcceptedAt) {
          throw this.conflict('SHIPMENT_RECALL_CARRIER_ACCEPTED', 'Carrier-accepted dispatch cannot be recalled');
        }
        const tracking = await tx
          .select({ status: wmsTables.shipmentTracking.status })
          .from(wmsTables.shipmentTracking)
          .where(eq(wmsTables.shipmentTracking.dispatchAttemptId, attempt.id))
          .orderBy(asc(wmsTables.shipmentTracking.timestamp), asc(wmsTables.shipmentTracking.id))
          .for('update');
        if (tracking.some((row) => ['in_transit', 'delivered'].includes(row.status))) {
          throw this.conflict(
            'SHIPMENT_RECALL_CARRIER_PROGRESS_EXISTS',
            'In-transit or delivered tracking evidence forbids recall',
          );
        }
        // 발송 증거: 활성 waybill 이 반드시 used 여야 한다(구 invoice=used 게이트의 계승). voidForRecall 이
        // shipmentId 로 다시 찾으므로 여기선 상태 확인만 한다(attempt.waybillId 로 로드하지 않는다).
        const activeWaybill = await this.waybills.getActiveWaybill(shipmentId, tx);
        if (!activeWaybill || activeWaybill.status !== 'used') {
          throw this.conflict(
            'SHIPMENT_RECALL_WAYBILL_NOT_USED',
            'Active shipment waybill is not the used dispatch waybill',
          );
        }

        const intent: RecallIntent = { ...initialIntent, attemptNo: attempt.attemptNo };
        const before = { shipment, attempt, intent };
        await tx
          .update(wmsTables.shipmentOperations)
          .set({ beforeManifestSnapshot: before })
          .where(eq(wmsTables.shipmentOperations.id, operationId));
        await tx
          .update(wmsTables.shipmentOperationMembers)
          .set({ beforeManifestSnapshot: before })
          .where(
            and(
              eq(wmsTables.shipmentOperationMembers.operationId, operationId),
              eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
              eq(wmsTables.shipmentOperationMembers.role, 'source'),
            ),
          );

        // 검역: attempt/shipment 를 recovery_required 로 CAS 한다. resumePendingInTransaction 의 시작 게이트가
        // 이 상태를 요구하므로 voidForRecall·역전보다 먼저 수행한다.
        const now = new Date();
        const [quarantinedAttempt] = await tx
          .update(wmsTables.dispatchAttempts)
          .set({ status: 'recovery_required', recoveryCode: 'DISPATCH_RECALL_PENDING', updatedAt: now })
          .where(
            and(eq(wmsTables.dispatchAttempts.id, attempt.id), eq(wmsTables.dispatchAttempts.status, 'dispatched')),
          )
          .returning({ id: wmsTables.dispatchAttempts.id });
        if (!quarantinedAttempt) throw this.conflict('SHIPMENT_RECALL_ATTEMPT_CHANGED', 'Dispatch attempt changed');
        await transitionShipments(tx, {
          shipmentIds: [shipmentId],
          from: ['shipped'],
          to: 'recovery_required',
          recoveryCode: 'DISPATCH_RECALL_PENDING',
          at: now,
          stale: () => this.conflict('SHIPMENT_RECALL_SHIPMENT_CHANGED', 'Shipment changed'),
        });

        // waybill used→voided. 동기 tx-local(carrier HTTP 없음) — 구 async invoice void saga 를 대체한다.
        await this.waybills.voidForRecall(
          shipmentId,
          { reason: `shipment_recall:${dto.reason}` },
          `${idempotencyKey}:waybill-void`,
          actor,
          tx,
        );
        await this.audit.logUserActionRequired(
          'shipment.dispatch.recall.requested',
          'fulfillment',
          `Recall operation ${operationId} requested for dispatch attempt ${attempt.id}`,
          { userId: actor.id },
          {
            operationId,
            shipmentId,
            dispatchAttemptId: attempt.id,
            attemptNo: attempt.attemptNo,
            physicalRecoveryConfirmed: true,
            reason: dto.reason,
          },
          tx,
        );

        // voidForRecall 이 동기 완료(waybill=voided)했으므로 같은 tx 에서 재고 역전을 인라인 실행 → 동기 완료.
        // 구 구조에선 recovery worker 가 나중에 부르던 것을 report 가 직접 호출한다.
        await this.resumePendingInTransaction(operationId, tx);

        const response: ShipmentRecallResponseDto = {
          operationId,
          shipmentId,
          dispatchAttemptId: attempt.id,
          operationStatus: 'completed',
          invoiceOperationId: null,
        };
        return { response, resourceType: 'shipment_operation', resourceId: operationId, operationId };
      },
    );
    return this.currentResponse(accepted.operationId);
  }

  /** 입점사 상자 되돌리기(K3 N10) — 같은 작업 기록 행·같은 응답, 재고 원장·예약·추적 게이트 없음. */
  private async reportSupplier(
    tx: DbTx,
    p: {
      operationId: string;
      initialIntent: Omit<RecallIntent, 'attemptNo'>;
      shipmentId: string;
      dispatchAttemptId: string;
      dto: RecallShipmentDispatchDto;
      idempotencyKey: string;
      requestHash: string;
      actor: ShipmentRecallActor;
    },
  ) {
    const { operationId, shipmentId, dto, actor } = p;
    const recalledAt = new Date();
    const result = await recallSupplierShipment(
      {
        shipments: this.shipments,
        fulfillmentsV2: this.fulfillmentsV2,
        invariant: this.invariant,
        voidUsedWaybill: async (id, trx) => {
          await this.waybills.voidForRecall(
            id,
            { reason: `shipment_recall:${dto.reason}` },
            `${p.idempotencyKey}:waybill-void`,
            actor,
            trx,
          );
        },
      },
      tx,
      {
        shipmentId,
        dispatchAttemptId: p.dispatchAttemptId,
        recallOperationId: operationId,
        expectedManifestVersion: dto.expectedManifestVersion,
        actorId: actor.id,
        at: recalledAt,
        onLocked: async ({ shipment, attempt }) => {
          const intent: RecallIntent = { ...p.initialIntent, attemptNo: attempt.attemptNo };
          const before = { shipment, attempt, intent };
          await tx.insert(wmsTables.shipmentOperations).values({
            id: operationId,
            type: 'recall',
            status: 'pending',
            operatorId: actor.id,
            reason: dto.reason,
            reasonCode: dto.reason,
            csCaseId: dto.csCaseId ?? null,
            note: dto.note ?? null,
            idempotencyKey: p.idempotencyKey,
            requestHash: p.requestHash,
            beforeManifestSnapshot: before,
          });
          await tx.insert(wmsTables.shipmentOperationMembers).values({
            operationId,
            shipmentId,
            role: 'source',
            beforeManifestVersion: dto.expectedManifestVersion,
            beforeManifestSnapshot: before,
          });
          await this.audit.logUserActionRequired(
            'shipment.dispatch.recall.requested',
            'fulfillment',
            `Recall operation ${operationId} requested for supplier dispatch attempt ${p.dispatchAttemptId}`,
            { userId: actor.id },
            {
              operationId,
              shipmentId,
              dispatchAttemptId: p.dispatchAttemptId,
              attemptNo: attempt.attemptNo,
              owner: 'supplier',
              physicalRecoveryConfirmed: true,
              reason: dto.reason,
            },
            tx,
          );
        },
      },
    );
    const after = {
      shipment: result.shipment,
      dispatchAttempt: result.attempt,
      fulfillmentOrders: result.summaries,
    };
    await tx
      .update(wmsTables.shipmentOperationMembers)
      .set({ afterManifestVersion: result.shipment.manifestVersion, afterManifestSnapshot: after })
      .where(
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      );
    await tx
      .update(wmsTables.shipmentOperations)
      .set({ status: 'completed', afterManifestSnapshot: after, lastError: null, completedAt: recalledAt })
      .where(eq(wmsTables.shipmentOperations.id, operationId));
    await this.audit.logUserActionRequired(
      'shipment.dispatch.recall.completed',
      'fulfillment',
      `Recalled supplier dispatch attempt ${p.dispatchAttemptId} and reopened shipment ${shipmentId}`,
      { userId: actor.id },
      {
        operationId,
        shipmentId,
        dispatchAttemptId: p.dispatchAttemptId,
        attemptNo: result.attemptNo,
        owner: 'supplier',
        physicalRecoveryConfirmed: true,
        reason: dto.reason,
      },
      tx,
    );
    const response: ShipmentRecallResponseDto = {
      operationId,
      shipmentId,
      dispatchAttemptId: p.dispatchAttemptId,
      operationStatus: 'completed',
      invoiceOperationId: null,
    };
    return { response, resourceType: 'shipment_operation' as const, resourceId: operationId, operationId };
  }

  private async resumePendingInTransaction(operationId: string, tx: DbTx): Promise<ShipmentRecallResponseDto> {
    const [operation] = await tx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, operationId))
      .limit(1)
      .for('update');
    if (!operation || operation.type !== 'recall')
      throw new NotFoundException(`Recall operation ${operationId} not found`);
    const intent = this.intent(operation.beforeManifestSnapshot);
    if (operation.status === 'completed') return this.currentResponse(operationId, tx);
    if (!['pending', 'recovery_required'].includes(operation.status)) {
      throw this.conflict('SHIPMENT_RECALL_NOT_RESUMABLE', `Recall operation is ${operation.status}`);
    }
    const [member] = await tx
      .select()
      .from(wmsTables.shipmentOperationMembers)
      .where(
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, intent.shipmentId),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      )
      .limit(1)
      .for('update');
    if (!member) throw this.conflict('SHIPMENT_RECALL_OWNER_MISSING', 'Recall operation has no exact source member');

    await this.reservations.lockShipmentGraphForDispatch(intent.shipmentId, tx);
    const [shipment] = await tx
      .select()
      .from(wmsTables.shipments)
      .where(eq(wmsTables.shipments.id, intent.shipmentId))
      .limit(1)
      .for('update');
    if (!shipment) throw new NotFoundException(`Shipment ${intent.shipmentId} not found`);
    const [attempt] = await tx
      .select()
      .from(wmsTables.dispatchAttempts)
      .where(eq(wmsTables.dispatchAttempts.id, intent.dispatchAttemptId))
      .limit(1)
      .for('update');
    if (!attempt || attempt.shipmentId !== intent.shipmentId || attempt.attemptNo !== intent.attemptNo) {
      throw this.conflict('SHIPMENT_RECALL_ATTEMPT_CHANGED', 'Exact dispatch attempt ownership changed');
    }
    if (shipment.status !== 'recovery_required' || shipment.recoveryCode !== 'DISPATCH_RECALL_PENDING') {
      throw this.conflict('SHIPMENT_RECALL_SHIPMENT_NOT_RECOVERING', 'Shipment is not in exact recall recovery');
    }
    if (attempt.status !== 'recovery_required' || attempt.recoveryCode !== 'DISPATCH_RECALL_PENDING') {
      throw this.conflict('SHIPMENT_RECALL_ATTEMPT_NOT_RECOVERING', 'Dispatch attempt is not in exact recall recovery');
    }
    if (attempt.carrierAcceptedAt) {
      throw this.conflict('SHIPMENT_RECALL_CARRIER_ACCEPTED', 'Carrier acceptance appeared during recovery');
    }
    const blockingTracking = await tx
      .select({ id: wmsTables.shipmentTracking.id })
      .from(wmsTables.shipmentTracking)
      .where(
        and(
          eq(wmsTables.shipmentTracking.dispatchAttemptId, attempt.id),
          inArray(wmsTables.shipmentTracking.status, ['in_transit', 'delivered']),
        ),
      )
      .orderBy(asc(wmsTables.shipmentTracking.id))
      .for('update');
    if (blockingTracking.length) {
      throw this.conflict('SHIPMENT_RECALL_CARRIER_PROGRESS_EXISTS', 'Carrier progress appeared during recovery');
    }
    // waybill void 게이트는 여기서 재확인하지 않는다 — report 가 같은 tx 에서 voidForRecall(used→voided)을
    // 방금 성공시킨 뒤 이 메서드를 인라인 호출하므로 이미 voided 가 보장된다(구 invoice.status='voided' 게이트 대체).

    // 원장 되돌림이 (SKU, 창고) 잠금을 잡기 «전에» 배정이 바뀔 상자를 잠근다(잠금 순서: 상자 묶음 → 재고) — 끝의 맞추기가
    // 기다리던 상자를 그 잠금을 쥔 채 잠그면 같은 SKU 의 원장 명령과 교착한다. 변화 = 줄마다 되돌아올 실물. 나눌 재고 +q 로
    // 어림한 «받을 줄»은 실제 결과(되돌아온 줄이 제 순위로 끼어든 결과)의 상위집합이다 — 앞선 줄은 같게, 뒤 줄은 같거나 덜 받는다.
    const recallWarehouseId = warehouseIdOf(shipment);
    const returningQtyBySku = new Map<string, number>();
    for (const line of await tx
      .select({ skuId: wmsTables.shipmentLines.skuId, qty: wmsTables.shipmentLines.qty })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, intent.shipmentId))) {
      returningQtyBySku.set(line.skuId, (returningQtyBySku.get(line.skuId) ?? 0) + line.qty);
    }
    await this.inventory.lockAllocationBoxes(
      [...returningQtyBySku].map(([skuId, delta]) => ({ skuId, warehouseId: recallWarehouseId, delta })),
      tx,
    );

    const recalledAt = new Date();
    const reversalJournalId = randomUUID();
    await tx.insert(wmsTables.stockJournals).values({
      id: reversalJournalId,
      sourceType: 'SHIPMENT_RECALL',
      sourceId: operationId,
      idempotencyKey: `shipment-recall:${operationId}`,
      actorId: intent.actorId,
    });
    const reversal = await this.inventory.reverseShipmentDispatch(
      {
        dispatchAttemptId: intent.dispatchAttemptId,
        reversalJournalId,
        recallOperationId: operationId,
        actorId: intent.actorId,
        reason: intent.reason,
        occurredAt: recalledAt,
      },
      tx,
    );
    const restored = await this.reservations.restoreForRecall(
      intent.shipmentId,
      intent.dispatchAttemptId,
      operationId,
      tx,
    );
    const quantitiesByLine = new Map<string, number>();
    for (const source of reversal.sources) {
      quantitiesByLine.set(source.shipmentLineId, (quantitiesByLine.get(source.shipmentLineId) ?? 0) + source.quantity);
    }
    const lines = await tx
      .select()
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.shipmentId, intent.shipmentId))
      .orderBy(asc(wmsTables.shipmentLines.id))
      .for('update');
    if (
      lines.length === 0 ||
      lines.some((line) => quantitiesByLine.get(line.id) !== line.qty) ||
      restored.restoredQuantity !== lines.reduce((sum, line) => sum + line.qty, 0)
    ) {
      throw this.conflict('SHIPMENT_RECALL_QUANTITY_MISMATCH', 'Reversal and reservation restoration must be exact');
    }
    const fulfillmentOrderIds = new Set<string>();
    for (const line of lines) {
      const [item] = await tx
        .select()
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.id, line.fulfillmentOrderItemId))
        .limit(1)
        .for('update');
      if (!item || item.shippedQty < line.qty) {
        throw this.conflict(
          'SHIPMENT_RECALL_FOI_PROGRESS_MISMATCH',
          `FOI ${line.fulfillmentOrderItemId} is not shipped`,
        );
      }
      fulfillmentOrderIds.add(item.fulfillmentOrderId);
      await tx
        .update(wmsTables.fulfillmentOrderItems)
        .set({ shippedQty: item.shippedQty - line.qty, updatedAt: recalledAt })
        .where(eq(wmsTables.fulfillmentOrderItems.id, item.id));
    }
    const [updatedShipment] = await transitionShipments(tx, {
      shipmentIds: [shipment.id],
      from: ['recovery_required'],
      to: 'draft',
      expect: { recoveryCode: 'DISPATCH_RECALL_PENDING', manifestVersion: shipment.manifestVersion },
      at: recalledAt,
      stale: () => this.conflict('SHIPMENT_RECALL_SHIPMENT_CHANGED', 'Shipment changed during recall'),
    });
    const [recalledAttempt] = await tx
      .update(wmsTables.dispatchAttempts)
      .set({
        status: 'recalled',
        reversalJournalId: reversal.reversalJournalId,
        recalledAt,
        recoveryCode: null,
        updatedAt: recalledAt,
      })
      .where(
        and(
          eq(wmsTables.dispatchAttempts.id, attempt.id),
          eq(wmsTables.dispatchAttempts.status, 'recovery_required'),
          eq(wmsTables.dispatchAttempts.recoveryCode, 'DISPATCH_RECALL_PENDING'),
        ),
      )
      .returning();
    if (!recalledAttempt)
      throw this.conflict('SHIPMENT_RECALL_ATTEMPT_CHANGED', 'Dispatch attempt changed during recall');
    if (fulfillmentOrderIds.size > 0) {
      await tx
        .update(wmsTables.fulfillmentOrders)
        .set({ shippedAt: null, updatedAt: recalledAt })
        .where(inArray(wmsTables.fulfillmentOrders.id, [...fulfillmentOrderIds]));
    }
    // 원장 되돌림 → 고정분 되살리기 → draft 전이가 다 끝난 끝에서 한 번 맞춘다 — 원장만 되돌려진 중간에 맞추면
    // 기다리던 draft 줄이 아직 고정분인 재고를 받는다. 돌아온 줄은 수요 줄이 되어 제 순서대로 다시 받는다.
    // 판매 가능 수량은 바로 뒤 회수 마무리가 다시 계산한다
    await this.allocationSettler.settle(
      [...new Set(lines.map((line) => line.skuId))].map((skuId) => ({ warehouseId: recallWarehouseId, skuId })),
      { kind: 'shipment', operation: 'recall', shipmentId: intent.shipmentId },
      tx,
      { sellableByCaller: true },
    );
    await this.reservations.finalizeRecallRestoration(
      intent.shipmentId,
      [...new Set([...reversal.affectedSkuIds, ...restored.affectedSkuIds])],
      tx,
    );

    await this.shipments.enqueue(
      shipmentDispatchRecalledOutboxEvent({
        shipmentId: intent.shipmentId,
        dispatchAttemptId: intent.dispatchAttemptId,
        attemptNo: intent.attemptNo,
        recallOperationId: operationId,
        recalledAt: recalledAt.toISOString(),
      } satisfies ShipmentDispatchRecalledPayload),
      tx,
    );
    const summaries = await this.fulfillmentSummaries([...fulfillmentOrderIds], tx);
    for (const summary of summaries) {
      if (summary.outstandingQty <= 0) {
        throw this.conflict(
          'SHIPMENT_RECALL_FO_NOT_REOPENED',
          `FO ${summary.fulfillmentOrderId} has no demand to reopen`,
        );
      }
      await this.fulfillmentsV2.enqueue(
        fulfillmentReopenedOutboxEvent({
          fulfillmentOrderId: summary.fulfillmentOrderId,
          salesOrderId: summary.salesOrderId,
          dispatchAttemptId: intent.dispatchAttemptId,
          recallOperationId: operationId,
          reopenedAt: recalledAt.toISOString(),
          shippedQty: summary.shippedQty,
          canceledQty: summary.canceledQty,
          outstandingQty: summary.outstandingQty,
        } satisfies FulfillmentReopenedPayload),
        tx,
      );
    }
    const after = {
      shipment: updatedShipment,
      dispatchAttempt: recalledAttempt,
      reversalJournalId,
      restoredReservationIds: restored.reservationIds,
      fulfillmentOrders: summaries,
    };
    await tx
      .update(wmsTables.shipmentOperationMembers)
      .set({ afterManifestVersion: updatedShipment.manifestVersion, afterManifestSnapshot: after })
      .where(
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, intent.shipmentId),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      );
    await tx
      .update(wmsTables.shipmentOperations)
      .set({ status: 'completed', afterManifestSnapshot: after, lastError: null, completedAt: recalledAt })
      .where(eq(wmsTables.shipmentOperations.id, operationId));
    await this.audit.logUserActionRequired(
      'shipment.dispatch.recall.completed',
      'fulfillment',
      `Recalled dispatch attempt ${intent.dispatchAttemptId} and reopened shipment ${intent.shipmentId}`,
      { userId: intent.actorId },
      {
        operationId,
        shipmentId: intent.shipmentId,
        dispatchAttemptId: intent.dispatchAttemptId,
        attemptNo: intent.attemptNo,
        reversalJournalId,
        originalStockEventIds: reversal.sources.map((source) => source.originalEventId),
        reversalStockEventIds: reversal.sources.map((source) => source.reversalEventId),
        restoredReservationIds: restored.reservationIds,
        physicalRecoveryConfirmed: intent.physicalRecoveryConfirmed,
        reason: intent.reason,
      },
      tx,
    );
    return this.currentResponse(operationId, tx);
  }

  getOperation(operationId: string): Promise<ShipmentRecallResponseDto> {
    return this.currentResponse(operationId);
  }

  private async currentResponse(operationId: string, tx?: DbTx): Promise<ShipmentRecallResponseDto> {
    return this.dbService.run(async (trx) => {
      const [operation] = await trx
        .select({
          status: wmsTables.shipmentOperations.status,
          snapshot: wmsTables.shipmentOperations.beforeManifestSnapshot,
        })
        .from(wmsTables.shipmentOperations)
        .where(and(eq(wmsTables.shipmentOperations.id, operationId), eq(wmsTables.shipmentOperations.type, 'recall')))
        .limit(1);
      if (!operation) throw new NotFoundException(`Recall operation ${operationId} not found`);
      const intent = this.intent(operation.snapshot);
      // recall 은 더 이상 invoiceOperations 를 만들지 않는다(동기 붕괴). DTO 하위호환을 위해 필드는 유지하되 항상 null.
      return {
        operationId,
        shipmentId: intent.shipmentId,
        dispatchAttemptId: intent.dispatchAttemptId,
        operationStatus:
          operation.status === 'completed'
            ? 'completed'
            : operation.status === 'recovery_required'
              ? 'recovery_required'
              : 'pending',
        invoiceOperationId: null,
      };
    }, tx);
  }

  private async fulfillmentSummaries(fulfillmentOrderIds: string[], tx: DbTx) {
    const result: Array<{
      fulfillmentOrderId: string;
      salesOrderId: string | null;
      shippedQty: number;
      canceledQty: number;
      outstandingQty: number;
    }> = [];
    for (const fulfillmentOrderId of fulfillmentOrderIds.sort()) {
      const [fo] = await tx
        .select({ salesOrderId: wmsTables.fulfillmentOrders.salesOrderId })
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, fulfillmentOrderId))
        .limit(1);
      if (!fo) throw new NotFoundException(`Fulfillment order ${fulfillmentOrderId} not found`);
      const items = await tx
        .select({
          qty: wmsTables.fulfillmentOrderItems.qty,
          shippedQty: wmsTables.fulfillmentOrderItems.shippedQty,
          canceledQty: wmsTables.fulfillmentOrderItems.canceledQty,
        })
        .from(wmsTables.fulfillmentOrderItems)
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrderId));
      const shippedQty = items.reduce((sum, item) => sum + item.shippedQty, 0);
      const canceledQty = items.reduce((sum, item) => sum + item.canceledQty, 0);
      result.push({
        fulfillmentOrderId,
        salesOrderId: fo.salesOrderId,
        shippedQty,
        canceledQty,
        outstandingQty: items.reduce((sum, item) => sum + item.qty, 0) - shippedQty - canceledQty,
      });
    }
    return result;
  }

  private intent(snapshot: unknown): RecallIntent {
    const candidate = snapshot as { intent?: RecallIntent } | null;
    if (
      candidate?.intent?.kind !== 'shipment_recall' ||
      candidate.intent.operationId === undefined ||
      candidate.intent.attemptNo === undefined
    ) {
      throw new Error('Shipment recall operation intent is missing or incomplete');
    }
    return candidate.intent;
  }

  private assertDto(dto: RecallShipmentDispatchDto): void {
    if (dto.physicalRecoveryConfirmed !== true) {
      throw new BadRequestException('physicalRecoveryConfirmed must be exactly true');
    }
    if (!SHIPMENT_RECALL_REASONS.includes(dto.reason)) throw new BadRequestException('Unsupported recall reason');
  }

  private requirePermission(actor: ShipmentRecallActor): void {
    if (
      !this.checkpoints.check('fulfillment.dispatch_recall', authzSubjectOf(actor), [
        FULFILLMENT_PERMISSION.DISPATCH_RECALL,
        FULFILLMENT_PERMISSION.DISPATCH_STATION_RECALL,
      ])
    ) {
      throw new ForbiddenException(`Missing required permission: ${FULFILLMENT_PERMISSION.DISPATCH_RECALL}`);
    }
  }

  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, message });
  }
}
