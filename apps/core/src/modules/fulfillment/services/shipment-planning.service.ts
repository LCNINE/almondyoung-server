import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectTypedDb, DbService } from '@app/db';
import type { SalesOrderCancellationOrigin } from '../direct-ship-cancel-notice/direct-ship-cancel-notice.types';
import { recordSupplierCancelNotices } from '../direct-ship-cancel-notice/record-supplier-cancel-notices';
import { PermissionCheckpoints } from '@app/authorization';
import type { ShippingAddress } from '@packages/event-contracts/streams';
import { and, asc, eq, inArray, or, sql } from 'drizzle-orm';
import { DbTx, wmsSchema, wmsTables } from '../../inventory/schema/inventory.schema';
import { cancellationVoidKey } from './waybill-void-keys';
import { loadHoldDetails } from '../stock-hold/held-shipments';
import { AuditService } from '../../inventory/shared/services/audit.service';
import {
  CancelShipmentOutstandingDto,
  PlanShipmentDto,
  ReviseShipmentRecipientDto,
  ShipmentPlanningActor,
  ShipmentDetailResponseDto,
  ShipmentSummaryResponseDto,
  FulfillmentOperationResponseDto,
  FulfillmentRequestOutcomeDto,
  ShipmentCommandReasonDto,
  ShipmentSplitMoveDto,
  SplitShipmentDto,
  SplitUnreservedShipmentDto,
} from '../dto/shipment-planning.dto';
import { FULFILLMENT_PERMISSION, FulfillmentPermission } from '../../../platform/auth/fulfillment-permissions';
import { authzSubjectOf } from '../../../platform/auth/system-actor';
import { BoxWithdrawalService, WorkItemRow } from './box-withdrawal.service';
import {
  assessCancelReadiness,
  CANCEL_BLOCKER,
  CancelBlockerCode,
  cancelBlockers,
  CancelReadiness,
  CancelSettleStep,
} from './cancel-readiness';
import { FulfillmentCommandService } from './fulfillment-command.service';
import { FulfillmentInvariantService } from './fulfillment-invariant.service';
import { FulfillmentWorkflowGate } from './fulfillment-workflow-gate.service';
import { ShipmentReservationService } from './shipment-reservation.service';
import { transitionShipments } from '../shipment/shipment-lifecycle';
import {
  editShipmentManifest,
  lockedAggregateOf,
  ManifestEditDeps,
  ManifestWriter,
} from '../shipment/shipment-manifest-edit';
import { ACTIVE_WORK_ITEM_STATUSES } from './work-item-status';
import {
  assertShipmentHasNoActiveWaybill,
  assertShipmentHasNoCustodyOrActiveWork,
  completeShipmentOperation,
  createShipmentOperation,
  type ShipmentOperationType,
  loadShipmentAggregate,
  lockShipmentAggregate,
  selectConfirmedReservationQtyByLine,
  shipmentSnapshot,
  ShipmentAggregate,
  ShipmentLineRow,
  ShipmentManifestSnapshot,
  ShipmentOperationMember,
  ShipmentRow,
} from './shipment-aggregate';
import { shrinkDraftLines } from './draft-line-shrink';
import { StockAllocationSettler } from '../stock-allocation/allocation-settler';
import type { AllocationTier } from '../stock-allocation/allocate';
import { combinedTierOf } from '../allocation-tier/combined-tier';
import { loadStockGiven } from '../allocation-tier/stock-given';
import { fillOrderForSplit, ItemLineFillOrder } from '../stock-allocation/fill-order';
import { shipmentOwnerOf, warehouseIdOf } from '../shipment/shipment-owner';
import { missingRecipientFields } from './recipient-completeness';
import { isUntrustedExternalLine } from './external-line-identity';
import { loadSellmateShipmentIds } from './sellmate-handed-over-shipments';
import { loadPendingCancellations } from '../reader/pending-cancellations';
import { loadOpenScanRejections } from '../reader/scan-rejections';
import { loadNeedsInfoLines, loadUntrustedLineSkus, needsInfoIssues } from '../outbound-preparation/needs-info';
import {
  classifyOperationReason,
  resolveOperationReason,
  type ResolvedOperationReason,
} from '../shipment/shipment-operation-reasons';

type CancelResponse = {
  operationId: string;
  operationStatus: 'pending' | 'completed';
  shipmentId: string;
  manifestVersion: number;
  shipment?: ShipmentManifestSnapshot;
};

/** 대기 중 취소를 재개하면 무엇이 막는지(cancellationResumeReadiness) */
export type CancellationResumeReadiness = {
  operationId: string;
  shipmentId: string;
  /** `cancelBlockers` 의 코드 + 대기 상자가 아니면 `SOURCE_STATE_CHANGED`. 비어 있으면 재개할 수 있다 */
  blockers: CancelBlockerCode[];
};

/** 재개 호출 하나의 결과 — completed 만 «이번 호출로 끝냈다»이다 */
export type CancellationResumeOutcome = 'completed' | 'blocked' | 'already_completed';

type PendingCancellationIntent = {
  kind: 'cancel_outstanding';
  shipmentId: string;
  expectedManifestVersion: number;
  lines: CancelShipmentOutstandingDto['lines'];
  reason: string;
  csCaseId: string | null;
  note: string | null;
};

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}

/** SKU 에 지정된 배송 프로필 — 지정이 없으면 null. 이름은 프로필 행이 있을 때만 있다. */
function deliveryProfileOf(
  sku: { profileId: string | null; profileName: string | null } | undefined,
): { id: string; name: string } | null {
  if (!sku?.profileId) return null;
  return { id: sku.profileId, name: sku.profileName ?? '' };
}

function assertPositiveSafeInteger(name: string, value: number): void {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new BadRequestException(`${name} must be a positive safe integer`);
  }
}

function sameJson(left: unknown, right: unknown): boolean {
  const normalize = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(normalize);
    if (!value || typeof value !== 'object') return typeof value === 'string' ? value.trim() : value;
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>)
        // null 과 undefined 를 같게 본다. @IsOptional() 은 null 을 통과시키므로 저장된
        // 스냅샷에 `deliveryNote: null` 이 남아 있을 수 있는데, 그걸 "키 없음"과 다르게
        // 읽으면 주소를 안 고친 정정에서도 manifestVersion 이 올라간다.
        .filter(([, entry]) => entry !== undefined && entry !== null)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, normalize(entry)]),
    );
  };
  return JSON.stringify(normalize(left)) === JSON.stringify(normalize(right));
}

/** manifestVersion 은 담지 않는다 — 구성 편집의 문이 reviseRecipient 를 보고 끝맺음에서 올린다 */
export type RecipientRevisionUpdate = { recipientSnapshot?: unknown; entrancePassword?: string };

export type RecipientRevisionOutcome = {
  update: RecipientRevisionUpdate;
  snapshotChanged: boolean;
  passwordChanged: boolean;
};

/**
 * 수령인 정정 요청을 shipments update 패치로 바꾼다.
 *
 * 공동현관 비번은 recipient_snapshot 밖에 사는 크리덴셜이지 배송 지시가 아니다.
 * 그래서 비번만 정정하면 recipientSnapshot 을 패치에 담지 않고(snapshotChanged=false),
 * 문도 manifestVersion 을 올리지 않는다 — 그 둘은 합배송 호환성(canonicalConsolidationRecipient)과 송장 멱등성
 * (waybill.recipientHash / manifestVersion)의 입력이라, 주소가 그대로인데 값이
 * 움직이면 이미 발행된 멀쩡한 송장이 stale 로 무효화된다.
 *
 * 빈 패치는 "바뀐 게 없다"는 뜻이며 호출자가 거절한다. 공백뿐인 비번은 정정으로
 * 치지 않는다(빈 값으로 지우는 경로는 이 커맨드의 범위 밖이다).
 */
export function resolveRecipientRevision(
  current: { recipientSnapshot: unknown; entrancePassword: string | null },
  requested: { recipientSnapshot?: unknown; entrancePassword?: string },
): RecipientRevisionOutcome {
  const update: RecipientRevisionUpdate = {};
  const snapshotChanged =
    requested.recipientSnapshot !== undefined && !sameJson(current.recipientSnapshot, requested.recipientSnapshot);
  if (snapshotChanged) update.recipientSnapshot = requested.recipientSnapshot;

  const nextPassword = requested.entrancePassword?.trim() ?? '';
  const passwordChanged = nextPassword !== '' && nextPassword !== current.entrancePassword;
  if (passwordChanged) update.entrancePassword = nextPassword;

  return { update, snapshotChanged, passwordChanged };
}

@Injectable()
export class ShipmentPlanningService {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly commands: FulfillmentCommandService,
    private readonly reservations: ShipmentReservationService,
    private readonly invariant: FulfillmentInvariantService,
    private readonly audit: AuditService,
    private readonly workflowGate: FulfillmentWorkflowGate,
    private readonly withdrawals: BoxWithdrawalService,
    private readonly checkpoints: PermissionCheckpoints,
    private readonly allocationSettler: StockAllocationSettler,
  ) {}

  async split(
    shipmentId: string,
    dto: SplitShipmentDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ) {
    this.workflowGate.assertV2MutationAllowed('shipment.split');
    this.assertReason(dto.reason);
    const resolvedReason = resolveOperationReason('split', dto);
    const moves = [...dto.moves].sort((a, b) => a.shipmentLineId.localeCompare(b.shipmentLineId));
    this.assertNoDuplicateIds(
      moves.map((move) => move.shipmentLineId),
      'split line',
    );

    return this.commands.execute(
      {
        commandType: 'shipment.split',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto, moves },
      },
      async (tx, _commandRequestId, requestHash) => {
        const aggregate = await this.lockAggregate(shipmentId, tx);
        this.assertShipmentVersion(aggregate.shipment, dto.expectedManifestVersion);
        if (aggregate.shipment.status !== 'draft') {
          throw this.conflict('SHIPMENT_NOT_DRAFT', `Shipment ${shipmentId} must be Draft to split`);
        }

        const applied = await editShipmentManifest(
          this.manifestDeps(),
          { shipmentIds: [shipmentId], allow: ['draft'] },
          async (writer, aggregates) => {
            const locked = lockedAggregateOf(aggregates, shipmentId);
            const lineById = new Map(locked.lines.map((line) => [line.id, line]));
            const selected = moves.map((move) => {
              const line = lineById.get(move.shipmentLineId);
              if (!line) throw new BadRequestException(`Shipment line ${move.shipmentLineId} is not in ${shipmentId}`);
              if (line.lineVersion !== move.expectedLineVersion) {
                throw this.conflict('SHIPMENT_LINE_STALE_VERSION', `Shipment line ${line.id} has changed`);
              }
              if (move.qty > line.qty)
                throw new BadRequestException(`Cannot move ${move.qty}; line ${line.id} has ${line.qty}`);
              // 입점사 상자는 줄째로만 나눈다 — 일부 수량을 옮기면 한 FOI 에 산 입점사 줄이 둘이 되고(N3),
              // 시트 판정·넘김이 줄을 FOI 로 하나만 찾다 500 으로 죽는다. 창고 상자는 그대로 일부 수량을 옮긴다.
              if (locked.shipment.supplierId !== null && move.qty !== line.qty) {
                throw this.conflict(
                  'SUPPLIER_SHIPMENT_PARTIAL_SPLIT',
                  `Supplier shipment ${shipmentId} splits whole lines only; line ${line.id} has ${line.qty}, move ${move.qty}`,
                );
              }
              return { move, line };
            });
            const totalSourceQty = locked.lines.reduce((total, line) => total + line.qty, 0);
            const totalMoveQty = selected.reduce((total, entry) => total + entry.move.qty, 0);
            if (totalMoveQty >= totalSourceQty) {
              throw new BadRequestException('A split must leave positive quantity in the source shipment');
            }

            return this.applySplit(tx, writer, {
              aggregate: locked,
              selected,
              newBoxFillsFirst: dto.newBoxFillsFirst ?? false,
              operation: 'split',
              actor,
              meta: dto,
              resolvedReason,
              idempotencyKey,
              requestHash,
            });
          },
          tx,
        );
        return this.completeSplit(tx, applied, actor, dto, 'shipment.split');
      },
      tx,
    );
  }

  /**
   * 재고가 모자란 상자에서 «있는 것» 은 두고 미예약 몫 전부를 새 draft 상자로 나눈다.
   * 몫은 화면이 아니라 잠금 «뒤» 의 확정 예약으로 계산한다 — 화면이 본 뒤 워커가 예약을 더 잡았을 수 있다.
   * 예약 0 라인은 통째로(라인 id 유지), 일부 예약 라인은 미예약 몫만 새 라인으로 옮긴다.
   */
  async splitUnreserved(
    shipmentId: string,
    dto: SplitUnreservedShipmentDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ) {
    this.workflowGate.assertV2MutationAllowed('shipment.split_unreserved');
    this.assertReason(dto.reason);
    const resolvedReason = resolveOperationReason('split', dto);

    return this.commands.execute(
      {
        commandType: 'shipment.split_unreserved',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto },
      },
      async (tx, _commandRequestId, requestHash) => {
        const aggregate = await this.lockAggregate(shipmentId, tx);
        this.assertShipmentVersion(aggregate.shipment, dto.expectedManifestVersion);
        if (aggregate.shipment.status !== 'draft') {
          throw this.conflict('SHIPMENT_NOT_DRAFT', `Shipment ${shipmentId} must be Draft to split`);
        }
        // draft 인데 복구 코드가 있는 상자(CANCEL_REPLAN_PENDING 등)는 복구 규칙이 다루는 중이다 — 나누면 길을 막는다
        if (aggregate.shipment.recoveryCode) {
          throw this.conflict('SHIPMENT_RECOVERY_IN_PROGRESS', `Shipment ${shipmentId} is already in recovery`);
        }
        const baseOrderId = aggregate.lines[0]?.salesOrderId;
        if (aggregate.lines.some((line) => line.salesOrderId !== baseOrderId)) {
          throw this.conflict('SHIPMENT_CONSOLIDATED', `Shipment ${shipmentId} carries lines of another sales order`);
        }

        const applied = await editShipmentManifest(
          this.manifestDeps(),
          { shipmentIds: [shipmentId], allow: ['draft'] },
          async (writer, aggregates) => {
            const locked = lockedAggregateOf(aggregates, shipmentId);
            const confirmedByLine = await this.confirmedReservationQtyByLine(
              locked.lines.map((line) => line.id),
              tx,
            );
            const lines = [...locked.lines].sort((a, b) => a.id.localeCompare(b.id));
            // 넘치게 예약된 라인이 다른 라인의 미예약 몫을 상쇄하지 않게 0 밑을 자른다(상자 합·판정과 같은 정의).
            // 불변식 검사가 잠금 단계에서 초과 예약을 막으므로 방어선이다 — 스펙으로는 닿지 않는다.
            const unreservedOf = (line: ShipmentLineRow) => Math.max(0, line.qty - (confirmedByLine.get(line.id) ?? 0));
            const totalUnreserved = lines.reduce((total, line) => total + unreservedOf(line), 0);
            const totalConfirmed = lines.reduce((total, line) => total + (confirmedByLine.get(line.id) ?? 0), 0);
            if (totalUnreserved <= 0) {
              throw this.conflict(
                'SHIPMENT_FULLY_RESERVED',
                `Shipment ${shipmentId} has no unreserved quantity to split`,
              );
            }
            if (totalConfirmed <= 0) {
              throw this.conflict(
                'SHIPMENT_NOTHING_RESERVED',
                `Shipment ${shipmentId} has no reserved quantity to keep; nothing would remain in the source`,
              );
            }

            const selected = lines
              .filter((line) => unreservedOf(line) > 0)
              .map((line) => ({
                move: { shipmentLineId: line.id, expectedLineVersion: line.lineVersion, qty: unreservedOf(line) },
                line,
              }));
            // 원래 줄이 먼저 받는다(기본) — 재고가 그대로면 맞춘 뒤에도 원래 상자는 전량 예약, 새 상자는 0 이다
            return this.applySplit(tx, writer, {
              aggregate: locked,
              selected,
              newBoxFillsFirst: false,
              operation: 'split-unreserved',
              actor,
              meta: dto,
              resolvedReason,
              idempotencyKey,
              requestHash,
            });
          },
          tx,
        );
        return this.completeSplit(tx, applied, actor, dto, 'shipment.split_unreserved');
      },
      tx,
    );
  }

  async reviseRecipient(
    shipmentId: string,
    dto: ReviseShipmentRecipientDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ) {
    this.workflowGate.assertV2MutationAllowed('shipment.revise_recipient');
    this.assertReason(dto.reason);
    const resolvedReason = resolveOperationReason('recipient_revision', dto);
    return this.commands.execute(
      {
        commandType: 'shipment.recipient_revision',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto },
      },
      async (tx, _commandRequestId, requestHash) => {
        const aggregate = await this.lockAggregate(shipmentId, tx);
        this.assertShipmentVersion(aggregate.shipment, dto.expectedManifestVersion);
        if (aggregate.shipment.status !== 'draft') {
          throw this.conflict('SHIPMENT_REOPEN_REQUIRED', 'Recipient can only be revised on a Draft shipment');
        }

        // manifestVersion +1(수령인이 바뀐 때만 — 비번만이면 그대로)은 문의 끝맺음이 한다
        // allocation-settle: 수령인만 바꾼다 — 줄·수량·상태가 그대로라 배정 입력이 바뀌지 않는다
        const { revision, overridesOrder, before, operation } = await editShipmentManifest(
          this.manifestDeps(),
          { shipmentIds: [shipmentId], allow: ['draft'] },
          async (writer, aggregates) => {
            const locked = lockedAggregateOf(aggregates, shipmentId);
            const revision = resolveRecipientRevision(
              {
                recipientSnapshot: locked.shipment.recipientSnapshot,
                entrancePassword: locked.shipment.entrancePassword,
              },
              dto,
            );
            if (!revision.snapshotChanged && !revision.passwordChanged) {
              // 비번 값은 메시지에 싣지 않는다 — 크리덴셜이라 예외 본문·로그에 남으면 안 된다.
              throw new BadRequestException('Recipient revision has no change');
            }
            // 배송 지시를 실제로 덮어쓸 때만 override 스코프를 요구한다. 비번만 고치는
            // 정정은 주문의 배송지를 건드리지 않으므로 이 판정에 들어가지 않는다.
            const orderRecipients = revision.snapshotChanged ? await this.loadOrderRecipientSnapshots(locked, tx) : [];
            const overridesOrder = orderRecipients.some((recipient) => !sameJson(recipient, dto.recipientSnapshot));
            if (overridesOrder) this.requirePermission(actor, FULFILLMENT_PERMISSION.SHIPMENT_OVERRIDE_RECIPIENT);

            const before = this.snapshot(locked);
            const operation = await this.createOperation(
              tx,
              'recipient_revision',
              actor,
              resolvedReason,
              dto.csCaseId,
              dto.note,
              idempotencyKey,
              requestHash,
              before,
            );
            await this.writeRecipientRevision(writer, shipmentId, revision);
            return { revision, overridesOrder, before, operation };
          },
          tx,
        );
        await this.invariant.assertFulfillmentOrders(aggregate.fulfillmentOrderIds, tx);
        const after = this.snapshot(await this.loadAggregate(shipmentId, tx));
        await this.completeOperation(tx, operation.id, [{ shipmentId, role: 'target', before, after }]);
        await this.auditCommand(tx, actor, 'shipment.revise_recipient', operation.id, dto.reason, {
          shipmentId,
          overridesOrder,
          // 비번은 값이 아니라 "바뀌었다"는 사실만 남긴다. before/after 스냅샷에도
          // entrancePassword 는 들어 있지 않다.
          entrancePasswordRevised: revision.passwordChanged,
          before,
          after,
        });

        const response = { operationId: operation.id, shipment: after };
        return { response, resourceType: 'shipment', resourceId: shipmentId, operationId: operation.id };
      },
      tx,
    );
  }

  /**
   * 채널 변경(#1016 5번 행)이 박스 수령인을 따라가게 한다. `reviseRecipient`(운영자)와 같은 검사·같은 기록을 하되 둘이 다르다:
   * 배치 밖 `planned` 도 받고(작업 항목은 구성 편집의 문이 `assertShipmentHasNoCustodyOrActiveWork` 로 막는다), 이 판매주문 밖의 라인을 실은 박스는 거절한다.
   * 거절은 `ConflictException({ code })` 다 — 호출자가 savepoint 를 되돌리고 대기로 남긴다.
   */
  async reviseRecipientFromChannel(
    shipmentId: string,
    salesOrderId: string,
    recipientSnapshot: ShippingAddress,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx: DbTx,
  ): Promise<{ changed: boolean }> {
    this.workflowGate.assertV2MutationAllowed('shipment.revise_recipient');
    return this.commands.execute<{ changed: boolean }>(
      {
        commandType: 'shipment.recipient_revision',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, salesOrderId, recipientSnapshot, origin: 'channel' },
      },
      async (tx, _commandRequestId, requestHash) => {
        // 출발한 박스는 잠금·불변식 검사에 들어가기 전에 거절한다 — 잠금 뒤에 한 번 더 확인한다.
        const [current] = await tx
          .select({ status: wmsTables.shipments.status })
          .from(wmsTables.shipments)
          .where(eq(wmsTables.shipments.id, shipmentId))
          .limit(1);
        if (!current) throw new NotFoundException(`Shipment ${shipmentId} not found`);
        if (current.status !== 'draft' && current.status !== 'planned') {
          throw this.conflict('SHIPMENT_REOPEN_REQUIRED', `Shipment ${shipmentId} is ${current.status}`);
        }
        const aggregate = await this.lockAggregate(shipmentId, tx);
        if (aggregate.shipment.status !== 'draft' && aggregate.shipment.status !== 'planned') {
          throw this.conflict('SHIPMENT_REOPEN_REQUIRED', `Shipment ${shipmentId} is ${aggregate.shipment.status}`);
        }
        if (aggregate.lines.some((line) => line.salesOrderId !== salesOrderId)) {
          throw this.conflict('SHIPMENT_CONSOLIDATED', `Shipment ${shipmentId} carries lines of another sales order`);
        }

        // allocation-settle: 수령인만 바꾼다 — 줄·수량·상태가 그대로라 배정 입력이 바뀌지 않는다
        const revised = await editShipmentManifest(
          this.manifestDeps(),
          { shipmentIds: [shipmentId], allow: ['draft', 'planned'] },
          async (writer, aggregates) => {
            const locked = lockedAggregateOf(aggregates, shipmentId);
            if (locked.shipment.status === 'planned') this.assertRecipientComplete(recipientSnapshot);

            const revision = resolveRecipientRevision(
              {
                recipientSnapshot: locked.shipment.recipientSnapshot,
                entrancePassword: locked.shipment.entrancePassword,
              },
              { recipientSnapshot },
            );
            if (!revision.snapshotChanged) return null;

            const before = this.snapshot(locked);
            const operation = await this.createOperation(
              tx,
              'recipient_revision',
              actor,
              { reason: 'CHANNEL_ORDER_MODIFIED', reasonCode: 'channel_order_modified', requestChannel: null },
              undefined,
              undefined,
              idempotencyKey,
              requestHash,
              before,
            );
            await this.writeRecipientRevision(writer, shipmentId, revision);
            return { before, operation };
          },
          tx,
        );
        if (!revised) {
          return { response: { changed: false }, resourceType: 'shipment', resourceId: shipmentId };
        }
        const { before, operation } = revised;
        await this.invariant.assertFulfillmentOrders(aggregate.fulfillmentOrderIds, tx);
        const after = this.snapshot(await this.loadAggregate(shipmentId, tx));
        await this.completeOperation(tx, operation.id, [{ shipmentId, role: 'target', before, after }]);
        await this.auditCommand(
          tx,
          actor,
          'shipment.revise_recipient_from_channel',
          operation.id,
          'CHANNEL_ORDER_MODIFIED',
          {
            shipmentId,
            salesOrderId,
            before,
            after,
          },
        );
        return {
          response: { changed: true },
          resourceType: 'shipment',
          resourceId: shipmentId,
          operationId: operation.id,
        };
      },
      tx,
    );
  }

  async plan(
    shipmentId: string,
    dto: PlanShipmentDto,
    idempotencyKey: string,
    actor: ShipmentPlanningActor,
    tx?: DbTx,
  ) {
    this.workflowGate.assertV2MutationAllowed('shipment.plan');
    return this.commands.execute(
      {
        commandType: 'shipment.plan',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto },
      },
      async (tx, _commandRequestId, requestHash) => {
        const aggregate = await this.lockAggregate(shipmentId, tx);
        warehouseIdOf(aggregate.shipment);
        this.assertShipmentVersion(aggregate.shipment, dto.expectedManifestVersion, dto.expectedReservationVersion);
        if (aggregate.shipment.status !== 'draft') {
          throw this.conflict('SHIPMENT_NOT_DRAFT', `Shipment ${shipmentId} must be Draft to plan`);
        }
        await this.assertNotHandedOverToSellmate(shipmentId, tx);
        await this.assertNoCustodyOrActiveWork(aggregate, tx);
        await this.assertNoActiveWaybill(shipmentId, tx);
        this.assertRecipientComplete(aggregate.shipment.recipientSnapshot);
        await this.assertPlanProfile(aggregate, dto.shippingProfileId, tx);
        await this.assertFullyReserved(aggregate, tx);
        await this.assertTrustedExternalLineIdentity(aggregate, tx);

        const before = this.snapshot(aggregate);
        const operation = await this.createOperation(
          tx,
          'plan',
          actor,
          { reason: 'Shipment planned', reasonCode: 'system_plan', requestChannel: null },
          undefined,
          undefined,
          idempotencyKey,
          requestHash,
          before,
        );
        // allocation-settle: plan 은 전량 예약된 상자만 통과해 나눌 재고가 바뀌지 않는다
        await transitionShipments(tx, {
          shipmentIds: [shipmentId],
          from: ['draft'],
          to: 'planned',
          shippingProfileId: dto.shippingProfileId,
          stale: 'unreachable',
        });
        await this.invariant.assertFulfillmentOrders(aggregate.fulfillmentOrderIds, tx);
        const after = this.snapshot(await this.loadAggregate(shipmentId, tx));
        await this.completeOperation(tx, operation.id, [{ shipmentId, role: 'target', before, after }]);
        await this.auditCommand(tx, actor, 'shipment.plan', operation.id, 'Shipment planned', {
          shipmentId,
          before,
          after,
        });
        const response = { operationId: operation.id, shipment: after };
        return { response, resourceType: 'shipment', resourceId: shipmentId, operationId: operation.id };
      },
      tx,
    );
  }

  /**
   * 상자 미처리분 취소. 호출자는 판매주문 V2 취소(`SalesOrdersService`)뿐이다 — 운영자 라우트는 K6 PR4(D1)에서 지웠고
   * `cancel-outstanding-callers.guard.spec.ts` 가 호출자를 고정한다.
   */
  async cancelOutstanding(
    shipmentId: string,
    dto: CancelShipmentOutstandingDto,
    idempotencyKey: string,
    // recordedOperatorId — 작업 기록의 처리자만 바꾼다. 권한 판정·요청 해시는 actor 그대로다
    actor: ShipmentPlanningActor & { recordedOperatorId?: string },
    // 요청 해시에 넣지 않는다 — 매번 새 uuid 라 같은 키 재전송이 불일치로 바뀐다(K3 PR6 N2)
    origin: SalesOrderCancellationOrigin | null,
    tx?: DbTx,
  ) {
    this.workflowGate.assertV2MutationAllowed('shipment.cancel_outstanding');
    this.assertReason(dto.reason);
    const resolvedReason = resolveOperationReason('cancel', dto);
    const recordedActor = actor.recordedOperatorId ? { ...actor, id: actor.recordedOperatorId } : actor;
    const requestedLines = [...dto.lines].sort((a, b) => a.shipmentLineId.localeCompare(b.shipmentLineId));
    this.assertNoDuplicateIds(
      requestedLines.map((line) => line.shipmentLineId),
      'cancellation line',
    );

    return this.commands.execute<CancelResponse>(
      {
        commandType: 'shipment.cancel_outstanding',
        idempotencyKey,
        canonicalRequest: { actorId: actor.id, shipmentId, ...dto, lines: requestedLines },
      },
      async (tx, commandRequestId, requestHash) => {
        const aggregate = await this.lockAggregate(shipmentId, tx);
        this.assertShipmentVersion(aggregate.shipment, dto.expectedManifestVersion);
        if (['shipped', 'in_transit', 'delivered'].includes(aggregate.shipment.status)) {
          throw this.conflict(
            'SHIPMENT_ALREADY_DISPATCHED',
            'Dispatched shipment lines are not outstanding; use recall or return',
          );
        }
        if (['canceled', 'superseded'].includes(aggregate.shipment.status)) {
          throw this.conflict('SHIPMENT_NOT_ACTIVE', `Shipment ${shipmentId} has no active outstanding demand`);
        }

        let pendingOperationId: string | null = null;

        if (aggregate.shipment.status === 'recovery_required') {
          pendingOperationId =
            aggregate.shipment.recoveryCode === 'CANCEL_REPLAN_PENDING'
              ? await this.findPendingCancellationOperationId(shipmentId, tx)
              : null;

          if (!pendingOperationId) {
            throw this.conflict('SHIPMENT_RECOVERY_IN_PROGRESS', `Shipment ${shipmentId} is already in recovery`);
          }
        }

        const lineById = new Map(aggregate.lines.map((line) => [line.id, line]));
        const selected = requestedLines.map((request) => {
          const line = lineById.get(request.shipmentLineId);
          if (!line) throw new BadRequestException(`Shipment line ${request.shipmentLineId} is not in ${shipmentId}`);
          if (line.lineVersion !== request.expectedLineVersion) {
            throw this.conflict('SHIPMENT_LINE_STALE_VERSION', `Shipment line ${line.id} has changed`);
          }
          if (request.qty > line.qty) {
            throw new BadRequestException(`Cannot cancel ${request.qty}; line ${line.id} has ${line.qty}`);
          }
          return { request, line };
        });
        const before = this.snapshot(aggregate);

        if (pendingOperationId) {
          this.requirePermission(actor, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN);

          const [operation] = await tx
            .select()
            .from(wmsTables.shipmentOperations)
            .where(eq(wmsTables.shipmentOperations.id, pendingOperationId))
            .limit(1)
            .for('update');

          if (!operation || operation.type !== 'cancel' || operation.status !== 'pending') {
            throw this.conflict('SHIPMENT_RECOVERY_IN_PROGRESS', `Shipment ${shipmentId} is already in recovery`);
          }

          const pending = this.pendingCancellationIntent(operation.afterManifestSnapshot);
          const mergedLines = new Map(pending.lines.map((line) => [line.shipmentLineId, line]));

          for (const { request, line } of selected) {
            const existing = mergedLines.get(line.id);
            const qty = (existing?.qty ?? 0) + request.qty;

            if (qty > line.qty) {
              throw new BadRequestException(`Cannot cancel ${qty}; line ${line.id} has ${line.qty}`);
            }

            mergedLines.set(line.id, { ...(existing ?? request), qty });
          }

          const pendingIntent: PendingCancellationIntent = {
            ...pending,
            lines: [...mergedLines.values()].sort((a, b) => a.shipmentLineId.localeCompare(b.shipmentLineId)),
          };

          await tx
            .update(wmsTables.shipmentOperations)
            .set({ afterManifestSnapshot: { pendingIntent } })
            .where(eq(wmsTables.shipmentOperations.id, pendingOperationId));
          await tx
            .update(wmsTables.shipmentOperationMembers)
            .set({ afterManifestSnapshot: { pendingIntent } })
            .where(
              and(
                eq(wmsTables.shipmentOperationMembers.operationId, pendingOperationId),
                eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
                eq(wmsTables.shipmentOperationMembers.role, 'source'),
              ),
            );
          await this.auditCommand(
            tx,
            actor,
            'shipment.cancel_outstanding.joined_pending',
            pendingOperationId,
            dto.reason,
            {
              shipmentId,
              requestedLines,
              before,
            },
          );

          const response: CancelResponse = {
            operationId: pendingOperationId,
            operationStatus: 'pending',
            shipmentId,
            manifestVersion: before.manifestVersion,
          };

          return {
            response,
            resourceType: 'shipment_operation',
            resourceId: pendingOperationId,
            operationId: pendingOperationId,
          };
        }

        const operation = await this.createOperation(
          tx,
          'cancel',
          recordedActor,
          resolvedReason,
          dto.csCaseId,
          dto.note,
          idempotencyKey,
          requestHash,
          before,
        );

        const readiness = await assessCancelReadiness(
          this.withdrawals,
          { aggregate, ownOperationId: null, lock: true },
          tx,
        );
        // 입점사 상자는 배치에 못 들어가고 송장은 발송 때만 생긴다 — 손질·대기·이탈이 필요하면 불변식이 깨진 것이다.
        // 대기 재개엔 판매주문 취소 출처가 없어 알릴 취소를 못 남기므로 그리로 보내지 않는다(K3 PR6 N4)
        if (aggregate.shipment.supplierId !== null && (readiness.kind !== 'ready' || readiness.steps.length > 0)) {
          throw new Error(
            `Supplier shipment ${shipmentId} cannot need cancellation settle steps or waiting (readiness ${readiness.kind})`,
          );
        }

        // 전체 취소 연결(E10, 스펙 §8): 시작된 배치의 박스를 전량 취소하면 대기가 아니라 이탈로 끝낸다.
        const withdrawal =
          readiness.kind === 'started_batch'
            ? await this.withdrawalTarget(aggregate, requestedLines, readiness, tx)
            : null;

        if (withdrawal) {
          this.requirePermission(actor, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN);
          await this.recordPendingIntent(tx, operation.id, aggregate, dto, requestedLines, before);
          const outcome = await this.withdrawals.begin(
            {
              batchId: withdrawal.batchId,
              shipmentId,
              shipmentStatus: aggregate.shipment.status,
              workItem: withdrawal.workItem,
              lines: aggregate.lines.map((line) => ({ id: line.id, skuId: line.skuId })),
              exitTo: 'canceled',
              reason: dto.reason,
              waitingOperationId: operation.id,
              actorId: actor.id,
              operationId: commandRequestId,
            },
            tx,
          );
          if (outcome.kind === 'exited') {
            const response = await this.finishWithdrawnCancellation(operation.id, tx);
            return { response, resourceType: 'shipment', resourceId: shipmentId, operationId: operation.id };
          }
          await this.auditCommand(tx, actor, 'shipment.cancel_outstanding.withdrawing', operation.id, dto.reason, {
            shipmentId,
            workItemId: outcome.workItem.id,
            requestedLines,
            before,
          });
          const response = {
            operationId: operation.id,
            operationStatus: 'pending' as const,
            shipmentId,
            manifestVersion: before.manifestVersion,
          };
          return { response, resourceType: 'shipment_operation', resourceId: operation.id, operationId: operation.id };
        }

        if (readiness.kind === 'unexcludable') throw this.conflict(readiness.blocker.code, readiness.blocker.message);

        // 시작된 배치의 상자(E10 이 아닌 일부 취소 등)와 막힘 있는 상자는 대기한다(스펙 §4.1).
        const settleable = readiness.kind === 'ready' && ['draft', 'planned'].includes(aggregate.shipment.status);

        if (!settleable) {
          this.requirePermission(actor, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN);
          await this.markActiveWorkItemWaitingForCancellation(shipmentId, operation.id, tx);
          // allocation-settle: 재계획 대기는 그 줄의 예약을 고정분으로 굳힐 뿐이라 다른 줄의 배정이 그대로다
          await transitionShipments(tx, {
            shipmentIds: [shipmentId],
            from: [aggregate.shipment.status],
            to: 'recovery_required',
            recoveryCode: 'CANCEL_REPLAN_PENDING',
            stale: 'unreachable',
          });
          await this.reservations.recompute(shipmentId, tx);
          await this.invariant.assertFulfillmentOrders(aggregate.fulfillmentOrderIds, tx);
          await this.recordPendingIntent(tx, operation.id, aggregate, dto, requestedLines, before);
          await this.auditCommand(tx, actor, 'shipment.cancel_outstanding.pending_replan', operation.id, dto.reason, {
            shipmentId,
            requestedLines,
            before,
          });
          const response = {
            operationId: operation.id,
            operationStatus: 'pending' as const,
            shipmentId,
            manifestVersion: before.manifestVersion,
          };
          return { response, resourceType: 'shipment_operation', resourceId: operation.id, operationId: operation.id };
        }

        // 손질(배치 빼기·송장 무효화·planned→draft)은 상자를 다시 여는 일이라 대기 갈래와 같은 권한을 요구한다.
        // 손질 없는 draft 즉시 취소는 권한을 묻지 않는다.
        if (readiness.steps.length) this.requirePermission(actor, FULFILLMENT_PERMISSION.SHIPMENT_REOPEN);

        await this.settleForCancellation(
          shipmentId,
          readiness.steps,
          { actor, operationId: operation.id, reason: dto.reason },
          tx,
        );
        const settled = await this.loadAggregate(shipmentId, tx);

        if (settled.shipment.status !== 'draft') {
          throw this.conflict('SHIPMENT_NOT_DRAFT', 'Only Draft outstanding can be canceled immediately');
        }

        await this.applyDraftCancellation(settled, selected, operation.id, dto, actor, origin, tx, before);
        const after = this.snapshot(await this.loadAggregate(shipmentId, tx));
        const response = {
          operationId: operation.id,
          operationStatus: 'completed' as const,
          shipmentId,
          manifestVersion: after.manifestVersion,
          shipment: after,
        };
        return { response, resourceType: 'shipment', resourceId: shipmentId, operationId: operation.id };
      },
      tx,
    );
  }

  /**
   * Resume the exact durable cancellation after invoice/work/custody/picking prerequisites have cleared.
   * 시작된 배치 밖이면 §4.1 과 같은 손질(시작 전 배치 빼기·`registered` 송장 무효화)을 먼저 한다 — 손으로 뺀 대기 상자가
   * 송장 때문에 막히지 않는다(스펙 §4.2). 남은 막힘은 재개 사전조건의 코드(`SHIPMENT_ACTIVE_INVOICE` 등)로 던진다.
   */
  async resumePendingCancellation(operationId: string, tx?: DbTx): Promise<CancelResponse> {
    return this.dbService.run(async (trx) => {
      const result = await this.resumeCancellation(operationId, trx);

      if (result.outcome !== 'blocked') return result.response;

      await this.assertNoActiveWaybill(result.aggregate.shipment.id, trx);
      await this.assertNoCustodyOrActiveWork(result.aggregate, trx);

      throw this.conflict(
        'CANCELLATION_BLOCKED',
        `Shipment ${result.aggregate.shipment.id} cannot resume cancellation: ${result.blockers.join(',')}`,
      );
    }, tx);
  }

  /** 이 상자를 원본으로 둔 대기 중 취소 오퍼레이션(가장 이른 것). 없으면 null. */
  async findPendingCancellationOperationId(shipmentId: string, tx?: DbTx): Promise<string | null> {
    return this.dbService.run(async (trx) => {
      const [pending] = await trx
        .select({ operationId: wmsTables.shipmentOperations.id })
        .from(wmsTables.shipmentOperationMembers)
        .innerJoin(
          wmsTables.shipmentOperations,
          eq(wmsTables.shipmentOperations.id, wmsTables.shipmentOperationMembers.operationId),
        )
        .where(
          and(
            eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId),
            eq(wmsTables.shipmentOperationMembers.role, 'source'),
            eq(wmsTables.shipmentOperations.type, 'cancel'),
            eq(wmsTables.shipmentOperations.status, 'pending'),
          ),
        )
        .orderBy(asc(wmsTables.shipmentOperations.createdAt))
        .limit(1);

      return pending?.operationId ?? null;
    }, tx);
  }

  /**
   * 대기 중 취소를 재개하면 무엇이 막는지 — 재개가 잠근 뒤 쓰는 판정(`assessCancelReadiness`)을 잠그지 않고 불러, 읽기와
   * 재개가 엇갈리지 않게 한다. 오퍼레이션이 없거나 대기 중이 아니면 null. 막힘이 없으면 빈 배열.
   */
  async cancellationResumeReadiness(operationId: string, tx?: DbTx): Promise<CancellationResumeReadiness | null> {
    return this.dbService.run(async (trx) => {
      const [operation] = await trx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, operationId))
        .limit(1);

      if (!operation || operation.type !== 'cancel' || operation.status !== 'pending') return null;

      const pending = this.pendingCancellationIntent(operation.afterManifestSnapshot);
      const aggregate = await this.loadAggregate(pending.shipmentId, trx);
      const readiness = await assessCancelReadiness(
        this.withdrawals,
        { aggregate, ownOperationId: operationId, lock: false },
        trx,
      );
      const blockers = cancelBlockers(readiness);

      // 대기 상자가 아니면(E10 이탈 중인 planned 상자 등) 재개가 CANCELLATION_SOURCE_STATE_CHANGED 로 던진다 — 미리 적는다.
      if (
        aggregate.shipment.status !== 'recovery_required' ||
        aggregate.shipment.recoveryCode !== 'CANCEL_REPLAN_PENDING'
      ) {
        blockers.push(CANCEL_BLOCKER.SOURCE_STATE_CHANGED);
      }

      return { operationId, shipmentId: pending.shipmentId, blockers };
    }, tx);
  }

  /**
   * 재개하되 막힘이면 'blocked' 로 접는다. 상태가 갈린 것(CANCELLATION_* 충돌)과 시작 전 배치에서 뺄 수 없는 것
   * (`unstartedExitBlocker` 의 코드)은 409 로 던진다.
   */
  async tryResumePendingCancellation(operationId: string, tx?: DbTx): Promise<CancellationResumeOutcome> {
    return this.dbService.run(async (trx) => (await this.resumeCancellation(operationId, trx)).outcome, tx);
  }

  private async resumeCancellation(
    operationId: string,
    trx: DbTx,
  ): Promise<
    | { outcome: 'completed' | 'already_completed'; response: CancelResponse }
    | { outcome: 'blocked'; aggregate: ShipmentAggregate; blockers: CancelBlockerCode[] }
  > {
    this.workflowGate.assertV2MutationAllowed('shipment.cancel_outstanding.resume');
    const [optimisticOperation] = await trx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, operationId))
      .limit(1);

    if (!optimisticOperation || optimisticOperation.type !== 'cancel') {
      throw new NotFoundException(`Cancellation operation ${operationId} not found`);
    }

    if (optimisticOperation.status === 'completed') {
      return { outcome: 'already_completed', response: await this.completedCancellationResponse(operationId, trx) };
    }

    if (optimisticOperation.status !== 'pending') {
      throw this.conflict(
        'CANCELLATION_OPERATION_NOT_PENDING',
        `Cancellation operation ${operationId} is ${optimisticOperation.status}`,
      );
    }

    const pending = this.pendingCancellationIntent(optimisticOperation.afterManifestSnapshot);
    const aggregate = await this.lockAggregate(pending.shipmentId, trx);
    const [operation] = await trx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, operationId))
      .limit(1)
      .for('update');

    if (!operation || operation.type !== 'cancel') {
      throw new NotFoundException(`Cancellation operation ${operationId} not found`);
    }

    if (operation.status === 'completed') {
      return { outcome: 'already_completed', response: await this.completedCancellationResponse(operationId, trx) };
    }

    if (operation.status !== 'pending') {
      throw this.conflict(
        'CANCELLATION_OPERATION_NOT_PENDING',
        `Cancellation operation ${operationId} is ${operation.status}`,
      );
    }

    const lockedPending = this.pendingCancellationIntent(operation.afterManifestSnapshot);

    if (JSON.stringify(lockedPending) !== JSON.stringify(pending)) {
      throw this.conflict('CANCELLATION_OPERATION_CHANGED_RETRY', 'Cancellation intent changed; retry resume');
    }

    const [member] = await trx
      .select({ shipmentId: wmsTables.shipmentOperationMembers.shipmentId })
      .from(wmsTables.shipmentOperationMembers)
      .where(
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, pending.shipmentId),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      )
      .limit(1);

    if (!member) {
      throw this.conflict(
        'CANCELLATION_OPERATION_MEMBER_MISSING',
        `Cancellation operation ${operationId} is not attached to shipment ${pending.shipmentId}`,
      );
    }

    if (
      aggregate.shipment.status !== 'recovery_required' ||
      aggregate.shipment.recoveryCode !== 'CANCEL_REPLAN_PENDING'
    ) {
      throw this.conflict(
        'CANCELLATION_SOURCE_STATE_CHANGED',
        `Shipment ${pending.shipmentId} is not waiting for cancellation replan`,
      );
    }
    this.assertShipmentVersion(aggregate.shipment, pending.expectedManifestVersion);
    const lineById = new Map(aggregate.lines.map((line) => [line.id, line]));
    const selected = pending.lines.map((request) => {
      const line = lineById.get(request.shipmentLineId);

      if (!line) {
        throw this.conflict(
          'CANCELLATION_LINE_CHANGED',
          `Shipment line ${request.shipmentLineId} is no longer in ${pending.shipmentId}`,
        );
      }

      if (line.lineVersion !== request.expectedLineVersion || request.qty > line.qty) {
        throw this.conflict('CANCELLATION_LINE_CHANGED', `Shipment line ${line.id} changed before resume`);
      }

      return { request, line };
    });

    const readiness = await assessCancelReadiness(
      this.withdrawals,
      { aggregate, ownOperationId: operationId, lock: true },
      trx,
    );

    if (readiness.kind === 'unexcludable') throw this.conflict(readiness.blocker.code, readiness.blocker.message);

    // 쓰기 전에 돌아간다 — 호출자가 준 트랜잭션에 반쯤 손질된 상자를 남기지 않는다.
    if (readiness.kind !== 'ready') return { outcome: 'blocked', aggregate, blockers: cancelBlockers(readiness) };

    await this.settleForCancellation(
      pending.shipmentId,
      readiness.steps,
      { actor: { id: operation.operatorId, roles: [] }, operationId, reason: pending.reason },
      trx,
    );
    await this.assertNoActiveWaybill(pending.shipmentId, trx);
    await this.assertNoCustodyOrActiveWork(aggregate, trx);
    const response = await this.applyPendingCancellation(operation, pending, aggregate, selected, trx);

    return { outcome: 'completed', response };
  }

  /**
   * 이탈로 나간 박스의 전체 취소를 끝낸다(E10). 박스가 나가는 트랜잭션에서만 부른다 — 이 서비스의 전체 취소(집은 게 없으면 즉시),
   * 되돌림 명령(`BoxReturnService`, 마지막 몫). 송장은 나가면서 이미 무효화됐다(`BoxWithdrawalService.exitIfDrained`).
   */
  async finishWithdrawnCancellation(operationId: string, tx: DbTx): Promise<CancelResponse> {
    const [operation] = await tx
      .select()
      .from(wmsTables.shipmentOperations)
      .where(eq(wmsTables.shipmentOperations.id, operationId))
      .limit(1)
      .for('update');
    if (!operation || operation.type !== 'cancel') {
      throw new NotFoundException(`Cancellation operation ${operationId} not found`);
    }
    if (operation.status !== 'pending') {
      throw this.conflict(
        'CANCELLATION_OPERATION_NOT_PENDING',
        `Cancellation operation ${operationId} is ${operation.status}`,
      );
    }
    const pending = this.pendingCancellationIntent(operation.afterManifestSnapshot);
    const aggregate = await this.lockAggregate(pending.shipmentId, tx);
    if (aggregate.shipment.status !== 'planned') {
      throw this.conflict(
        'CANCELLATION_SOURCE_STATE_CHANGED',
        `Shipment ${pending.shipmentId} is ${aggregate.shipment.status}, not the planned box that left its batch`,
      );
    }
    this.assertShipmentVersion(aggregate.shipment, pending.expectedManifestVersion);
    // 되돌림이 PACKED 에서 빼면 inspected_qty 와 line_version 이 바뀐다(정한 것 6) — 줄이 그대로인지는 버전 대신 수량으로 본다.
    const lineById = new Map(aggregate.lines.map((line) => [line.id, line]));
    const selected = pending.lines.map((request) => {
      const line = lineById.get(request.shipmentLineId);
      if (!line || request.qty !== line.qty) {
        throw this.conflict('CANCELLATION_LINE_CHANGED', `Shipment line ${request.shipmentLineId} changed before exit`);
      }
      return { request, line };
    });
    if (selected.length !== aggregate.lines.length) {
      throw this.conflict('CANCELLATION_LINE_CHANGED', `Shipment ${pending.shipmentId} lines changed before exit`);
    }
    await this.assertNoActiveWaybill(pending.shipmentId, tx);
    await this.assertNoCustodyOrActiveWork(aggregate, tx);
    return this.applyPendingCancellation(operation, pending, aggregate, selected, tx);
  }

  async getShipmentDetail(shipmentId: string, tx?: DbTx): Promise<ShipmentDetailResponseDto> {
    return this.dbService.run(async (trx) => {
      const aggregate = await this.loadAggregate(shipmentId, trx);
      const lineIds = aggregate.lines.map((line) => line.id);
      const skuIds = uniqueSorted(aggregate.lines.map((line) => line.skuId));
      const skuNamesQuery: Promise<
        Array<{ id: string; name: string; code: string; profileId: string | null; profileName: string | null }>
      > = skuIds.length
        ? trx
            .select({
              id: wmsTables.skus.id,
              name: wmsTables.skus.name,
              code: wmsTables.skus.code,
              profileId: wmsTables.skus.deliveryProfileId,
              profileName: wmsTables.deliveryProfiles.name,
            })
            .from(wmsTables.skus)
            .leftJoin(wmsTables.deliveryProfiles, eq(wmsTables.deliveryProfiles.id, wmsTables.skus.deliveryProfileId))
            .where(inArray(wmsTables.skus.id, skuIds))
        : Promise.resolve([]);
      const [reservations, waybills, workItems, attempts, origins, operations, skuNames] = await Promise.all([
        lineIds.length
          ? trx
              .select()
              .from(wmsTables.stockReservations)
              .where(inArray(wmsTables.stockReservations.shipmentLineId, lineIds))
              .orderBy(asc(wmsTables.stockReservations.createdAt), asc(wmsTables.stockReservations.id))
          : [],
        trx
          .select({
            id: wmsTables.waybills.id,
            status: wmsTables.waybills.status,
            trackingNo: wmsTables.waybills.trackingNo,
            carrier: wmsTables.waybills.carrier,
            manifestVersion: wmsTables.waybills.manifestVersion,
            issuedAt: wmsTables.waybills.issuedAt,
            voidedAt: wmsTables.waybills.voidedAt,
            lastError: wmsTables.waybills.lastError,
            nextAttemptAt: wmsTables.waybills.nextAttemptAt,
          })
          .from(wmsTables.waybills)
          .where(eq(wmsTables.waybills.shipmentId, shipmentId))
          .orderBy(asc(wmsTables.waybills.createdAt)),
        trx
          .select()
          .from(wmsTables.outboundBatchWorkItems)
          .where(eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId))
          .orderBy(asc(wmsTables.outboundBatchWorkItems.createdAt)),
        trx
          .select()
          .from(wmsTables.dispatchAttempts)
          .where(eq(wmsTables.dispatchAttempts.shipmentId, shipmentId))
          .orderBy(asc(wmsTables.dispatchAttempts.attemptNo)),
        this.loadSalesOrderLineOrigins(aggregate.lines, trx),
        trx
          .select({
            operationId: wmsTables.shipmentOperations.id,
            type: wmsTables.shipmentOperations.type,
            role: wmsTables.shipmentOperationMembers.role,
            status: wmsTables.shipmentOperations.status,
            lastError: wmsTables.shipmentOperations.lastError,
            operatorId: wmsTables.shipmentOperations.operatorId,
            reason: wmsTables.shipmentOperations.reason,
            storedReasonCode: wmsTables.shipmentOperations.reasonCode,
            requestChannel: wmsTables.shipmentOperations.requestChannel,
            note: wmsTables.shipmentOperations.note,
            createdAt: wmsTables.shipmentOperations.createdAt,
            completedAt: wmsTables.shipmentOperations.completedAt,
          })
          .from(wmsTables.shipmentOperationMembers)
          .innerJoin(
            wmsTables.shipmentOperations,
            eq(wmsTables.shipmentOperations.id, wmsTables.shipmentOperationMembers.operationId),
          )
          .where(eq(wmsTables.shipmentOperationMembers.shipmentId, shipmentId))
          .orderBy(asc(wmsTables.shipmentOperations.createdAt), asc(wmsTables.shipmentOperations.id)),
        skuNamesQuery,
      ]);
      const attemptIds = attempts.map((attempt) => attempt.id);
      const attemptSources: Array<typeof wmsTables.dispatchAttemptSources.$inferSelect> = attemptIds.length
        ? await trx
            .select()
            .from(wmsTables.dispatchAttemptSources)
            .where(inArray(wmsTables.dispatchAttemptSources.dispatchAttemptId, attemptIds))
            .orderBy(asc(wmsTables.dispatchAttemptSources.createdAt), asc(wmsTables.dispatchAttemptSources.id))
        : [];
      const trackingEvents = await trx
        .select()
        .from(wmsTables.shipmentTracking)
        .where(eq(wmsTables.shipmentTracking.shipmentId, shipmentId))
        .orderBy(asc(wmsTables.shipmentTracking.timestamp), asc(wmsTables.shipmentTracking.id));
      const pendingCancellation =
        aggregate.shipment.status === 'recovery_required' && aggregate.shipment.recoveryCode === 'CANCEL_REPLAN_PENDING'
          ? ((await loadPendingCancellations(trx, [shipmentId])).get(shipmentId) ?? null)
          : null;
      const needsInfo =
        aggregate.shipment.status === 'draft' && !aggregate.shipment.supplierId
          ? needsInfoIssues({
              lines: (await loadNeedsInfoLines(trx, [shipmentId])).get(shipmentId) ?? [],
              recipientSnapshot: aggregate.shipment.recipientSnapshot,
              untrustedSkuIds: (await loadUntrustedLineSkus(trx, [shipmentId])).get(shipmentId) ?? new Set(),
            })
          : [];
      const originByLineId = new Map(origins.map((origin) => [origin.salesOrderLineId, origin]));
      const skuById = new Map(skuNames.map((sku) => [sku.id, sku]));
      const reservationByLine = new Map<string, typeof reservations>();
      for (const reservation of reservations) {
        if (!reservation.shipmentLineId) continue;
        reservationByLine.set(reservation.shipmentLineId, [
          ...(reservationByLine.get(reservation.shipmentLineId) ?? []),
          reservation,
        ]);
      }
      return {
        ...aggregate.shipment,
        lines: aggregate.lines.map((line) => ({
          ...line,
          skuName: skuById.get(line.skuId)?.name ?? null,
          skuCode: skuById.get(line.skuId)?.code ?? null,
          deliveryProfile: deliveryProfileOf(skuById.get(line.skuId)),
          origin: line.salesOrderLineId ? (originByLineId.get(line.salesOrderLineId) ?? null) : null,
          reservations: reservationByLine.get(line.id) ?? [],
        })),
        waybills,
        workItems,
        dispatchAttempts: attempts.map((attempt) => ({
          ...attempt,
          sources: attemptSources
            .filter((source) => source.dispatchAttemptId === attempt.id)
            .map((source) => ({ ...source, quantity: source.qty })),
          trackingEvents: trackingEvents.filter((event) => event.dispatchAttemptId === attempt.id),
        })),
        operations: operations.map(({ storedReasonCode, ...operation }) => ({
          ...operation,
          reasonCode: classifyOperationReason(operation.type, {
            reasonCode: storedReasonCode,
            reason: operation.reason,
          }),
        })),
        pendingCancellation,
        scanRejection: (await loadOpenScanRejections(trx, [shipmentId])).get(shipmentId) ?? null,
        needsInfo,
      };
    }, tx);
  }

  async getFulfillmentShipments(fulfillmentOrderId: string, tx?: DbTx): Promise<ShipmentSummaryResponseDto[]> {
    return this.dbService.run(async (trx) => {
      const [fulfillmentOrder] = await trx
        .select({ id: wmsTables.fulfillmentOrders.id })
        .from(wmsTables.fulfillmentOrders)
        .where(eq(wmsTables.fulfillmentOrders.id, fulfillmentOrderId))
        .limit(1);
      if (!fulfillmentOrder) throw new NotFoundException(`Fulfillment order ${fulfillmentOrderId} not found`);
      const ownShipmentIds = trx
        .select({ id: wmsTables.shipmentLines.shipmentId })
        .from(wmsTables.shipmentLines)
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(eq(wmsTables.fulfillmentOrderItems.fulfillmentOrderId, fulfillmentOrderId));
      const rows = await trx
        .select({
          shipment: wmsTables.shipments,
          line: wmsTables.shipmentLines,
          allocationTier: wmsTables.fulfillmentOrderItems.allocationTier,
          lineFulfillmentOrderId: wmsTables.fulfillmentOrderItems.fulfillmentOrderId,
        })
        .from(wmsTables.shipmentLines)
        .innerJoin(wmsTables.shipments, eq(wmsTables.shipments.id, wmsTables.shipmentLines.shipmentId))
        .innerJoin(
          wmsTables.fulfillmentOrderItems,
          eq(wmsTables.fulfillmentOrderItems.id, wmsTables.shipmentLines.fulfillmentOrderItemId),
        )
        .where(inArray(wmsTables.shipmentLines.shipmentId, ownShipmentIds))
        .orderBy(asc(wmsTables.shipments.createdAt), asc(wmsTables.shipments.id), asc(wmsTables.shipmentLines.id));
      const byShipment = new Map<string, ShipmentSummaryResponseDto>();
      const tiersByShipment = new Map<string, AllocationTier[]>();
      const ordersByShipment = new Map<string, Set<string>>();
      for (const { shipment, line, allocationTier, lineFulfillmentOrderId } of rows) {
        const summary = byShipment.get(shipment.id) ?? {
          id: shipment.id,
          status: shipment.status,
          warehouseId: shipment.warehouseId,
          supplierId: shipment.supplierId,
          manifestVersion: shipment.manifestVersion,
          reservationVersion: shipment.reservationVersion,
          totalQty: 0,
          reservedQty: 0,
          inspectedQty: 0,
          recoveryCode: shipment.recoveryCode,
          stockGiven: null,
          allocationTier: 'normal',
          fulfillmentOrderIds: [],
        };
        summary.totalQty += line.qty;
        summary.reservedQty += line.reservedQty;
        summary.inspectedQty += line.inspectedQty;
        byShipment.set(shipment.id, summary);
        tiersByShipment.set(shipment.id, (tiersByShipment.get(shipment.id) ?? []).concat(allocationTier));
        ordersByShipment.set(shipment.id, (ordersByShipment.get(shipment.id) ?? new Set()).add(lineFulfillmentOrderId));
      }
      for (const summary of byShipment.values()) {
        // 줄에서 모은 상자라 순위가 없을 수 없다
        summary.allocationTier = combinedTierOf(tiersByShipment.get(summary.id) ?? []) ?? 'normal';
        summary.fulfillmentOrderIds = [...(ordersByShipment.get(summary.id) ?? [])].sort();
      }
      const holds = await loadHoldDetails(trx, [...byShipment.keys()]);
      for (const summary of byShipment.values()) {
        const hold = holds.get(summary.id);
        if (hold) summary.stockHold = hold;
      }
      // 순위 변경으로 재고를 내준 기록은 우선 상자가 아니고 지금 모자란 draft 상자에만 싣는다(옛 우선할당과 같은 조건)
      const short = [...byShipment.values()].filter(
        (summary) =>
          summary.status === 'draft' && summary.allocationTier !== 'priority' && summary.reservedQty < summary.totalQty,
      );
      const given = await loadStockGiven(
        trx,
        short.map((summary) => summary.id),
      );
      for (const summary of short) summary.stockGiven = given.get(summary.id) ?? null;
      return [...byShipment.values()];
    }, tx);
  }

  async getOperation(operationId: string, tx?: DbTx): Promise<FulfillmentOperationResponseDto> {
    return this.dbService.run(async (trx) => {
      // Domain sagas take precedence over their completed command envelope so
      // polling never hides a pending/recovery_required provider state.
      const [shipmentOperation] = await trx
        .select()
        .from(wmsTables.shipmentOperations)
        .where(eq(wmsTables.shipmentOperations.id, operationId))
        .limit(1);
      if (shipmentOperation) {
        return {
          operationId,
          type: shipmentOperation.type,
          status: shipmentOperation.status,
          resourceType: 'shipment_operation',
          resourceId: operationId,
          lastError: shipmentOperation.lastError,
          responseSnapshot: shipmentOperation.afterManifestSnapshot,
          createdAt: shipmentOperation.createdAt,
          completedAt: shipmentOperation.completedAt,
        };
      }
      const [command] = await trx
        .select()
        .from(wmsTables.fulfillmentCommandRequests)
        .where(
          or(
            eq(wmsTables.fulfillmentCommandRequests.id, operationId),
            eq(wmsTables.fulfillmentCommandRequests.operationId, operationId),
          ),
        )
        .orderBy(asc(wmsTables.fulfillmentCommandRequests.createdAt))
        .limit(1);
      if (command) {
        return {
          operationId,
          type: command.commandType,
          status: command.status,
          resourceType: command.resourceType,
          resourceId: command.resourceId,
          lastError: command.lastError,
          responseSnapshot: command.responseSnapshot,
          createdAt: command.createdAt,
          completedAt: command.completedAt,
        };
      }
      throw new NotFoundException(`Fulfillment operation ${operationId} not found`);
    }, tx);
  }

  /**
   * 응답을 받지 못한 요청이 처리됐는지 요청 키로 확인한다. 키 기록과 처리는 한 트랜잭션이라
   * 기록이 없으면 처리되지 않은 것이다. 요청을 다시 실행하지 않는다.
   */
  async findRequestOutcome(
    commandType: string,
    idempotencyKey: string,
    tx?: DbTx,
  ): Promise<FulfillmentRequestOutcomeDto> {
    return this.dbService.run(async (trx) => {
      const table = wmsTables.fulfillmentCommandRequests;
      const [command] = await trx
        .select({ operationId: table.operationId, status: table.status, completedAt: table.completedAt })
        .from(table)
        .where(and(eq(table.commandType, commandType), eq(table.idempotencyKey, idempotencyKey)))
        .limit(1);
      if (!command) return { processed: false, operationId: null, status: null, completedAt: null };
      if (!command.operationId) {
        return { processed: true, operationId: null, status: command.status, completedAt: command.completedAt };
      }
      const operation = await this.getOperation(command.operationId, trx);
      return {
        processed: true,
        operationId: operation.operationId,
        status: operation.status,
        completedAt: operation.completedAt ?? command.completedAt,
      };
    }, tx);
  }

  /** 대기 중인 취소를 실제로 적용한다 — 옛 재개(CANCEL_REPLAN_PENDING)와 이탈 완료(E10)가 같은 꼬리를 쓴다. */
  private async applyPendingCancellation(
    operation: typeof wmsTables.shipmentOperations.$inferSelect,
    pending: PendingCancellationIntent,
    aggregate: ShipmentAggregate,
    selected: Array<{ request: CancelShipmentOutstandingDto['lines'][number]; line: ShipmentLineRow }>,
    tx: DbTx,
  ): Promise<CancelResponse> {
    const operationId = operation.id;
    // allocation-settle: applyDraftCancellation 이 상자의 모든 줄을 맞춘다
    await transitionShipments(tx, {
      shipmentIds: [pending.shipmentId],
      from: [aggregate.shipment.status],
      to: 'draft',
      expect: aggregate.shipment.status === 'recovery_required' ? { recoveryCode: 'CANCEL_REPLAN_PENDING' } : undefined,
      stale: 'unreachable',
    });
    await tx
      .delete(wmsTables.shipmentOperationMembers)
      .where(
        and(
          eq(wmsTables.shipmentOperationMembers.operationId, operationId),
          eq(wmsTables.shipmentOperationMembers.shipmentId, pending.shipmentId),
          eq(wmsTables.shipmentOperationMembers.role, 'source'),
        ),
      );

    const dto: CancelShipmentOutstandingDto = {
      expectedManifestVersion: pending.expectedManifestVersion,
      lines: pending.lines,
      reason: pending.reason,
      csCaseId: pending.csCaseId ?? undefined,
      note: pending.note ?? undefined,
    };
    const actor = { id: operation.operatorId, roles: [] };
    // 대기 재개엔 판매주문 취소 출처가 없다 — 입점사 상자는 대기로 오지 않는다(cancelOutstanding 의 N4 가드)
    await this.applyDraftCancellation(
      aggregate,
      selected,
      operation.id,
      dto,
      actor,
      null,
      tx,
      (operation.beforeManifestSnapshot as ShipmentManifestSnapshot | null) ?? undefined,
    );
    const after = this.snapshot(await this.loadAggregate(pending.shipmentId, tx));
    const response: CancelResponse = {
      operationId,
      operationStatus: 'completed',
      shipmentId: pending.shipmentId,
      manifestVersion: after.manifestVersion,
      shipment: after,
    };
    await tx
      .update(wmsTables.fulfillmentCommandRequests)
      .set({
        resourceType: 'shipment',
        resourceId: pending.shipmentId,
        responseSnapshot: response,
        updatedAt: new Date(),
      })
      .where(eq(wmsTables.fulfillmentCommandRequests.operationId, operationId));
    return response;
  }

  /** 대기 중인 취소의 의도(afterManifestSnapshot.pendingIntent)와 소스 멤버 — 옛 대기 갈래와 이탈 갈래가 같이 쓴다. */
  private async recordPendingIntent(
    tx: DbTx,
    operationId: string,
    aggregate: ShipmentAggregate,
    dto: CancelShipmentOutstandingDto,
    requestedLines: CancelShipmentOutstandingDto['lines'],
    before: ShipmentManifestSnapshot,
  ): Promise<void> {
    const pendingIntent: PendingCancellationIntent = {
      kind: 'cancel_outstanding',
      shipmentId: aggregate.shipment.id,
      expectedManifestVersion: dto.expectedManifestVersion,
      lines: requestedLines,
      reason: dto.reason,
      csCaseId: dto.csCaseId ?? null,
      note: dto.note ?? null,
    };
    await tx
      .update(wmsTables.shipmentOperations)
      .set({ afterManifestSnapshot: { pendingIntent } })
      .where(eq(wmsTables.shipmentOperations.id, operationId));
    await tx.insert(wmsTables.shipmentOperationMembers).values({
      operationId,
      shipmentId: aggregate.shipment.id,
      role: 'source',
      beforeManifestVersion: before.manifestVersion,
      beforeManifestSnapshot: before,
      afterManifestSnapshot: { pendingIntent },
    });
  }

  /**
   * 전체 취소 연결의 대상(정한 것 10) — 박스 전량 취소, 시작된 배치의 활성 작업 항목(준비도가 FOR UPDATE 로 잡아 넘긴다),
   * 활성 송장이 나갈 때 무효화할 수 있음(없거나 `registered` — `BoxWithdrawalService.exitWaybill`), 이탈을 막는 사유 없음.
   * 아니면 null — 옛 CANCEL_REPLAN_PENDING 대기(부분 취소는 E11, 세션 recovery_required·무효화할 수 없는 송장 등은 운영자 몫).
   * 이미 빼는 중이면 begin 이 canceled 로 올린다.
   */
  private async withdrawalTarget(
    aggregate: ShipmentAggregate,
    requestedLines: CancelShipmentOutstandingDto['lines'],
    started: Extract<CancelReadiness, { kind: 'started_batch' }>,
    tx: DbTx,
  ): Promise<{ batchId: string; workItem: WorkItemRow } | null> {
    const requestedByLine = new Map(requestedLines.map((line) => [line.shipmentLineId, line.qty]));

    const whole =
      requestedLines.length === aggregate.lines.length &&
      aggregate.lines.every((line) => requestedByLine.get(line.id) === line.qty);
    if (!whole) return null;

    const { workItem, batchId } = started;

    // 이미 빼는 중이면 canceled 로 올린다 — 이 트랜잭션에서 나가지 않으니 송장 조건이 취소를 되돌리지 않는다. 옛 대기로 보내면
    // draft 로 나간 뒤 재개가 SHIPMENT_ACTIVE_INVOICE·CANCELLATION_LINE_CHANGED(PACKED 에서 뺄 때마다 line_version 이 오른다)에 막힌다.
    if (workItem.status === 'withdrawing') return { batchId, workItem };

    // 나갈 때 무효화할 수 없는 송장(`pending`·`allocated` 등)이면 이탈로 들이지 않는다 — 집은 게 없는 박스는 이 트랜잭션에서
    // 나가며 WITHDRAWAL_WAYBILL_NOT_VOIDABLE 로 취소 전체(판매 주문 취소 포함)를 되돌린다. 옛 대기가 그 취소를 받는다.
    if (!(await this.withdrawals.exitWaybill(aggregate.shipment.id, tx)).voidable) return null;

    const checked = await this.withdrawals.blockerOf(
      { batchId, shipmentId: aggregate.shipment.id, shipmentStatus: aggregate.shipment.status, workItem },
      tx,
    );

    return 'blocker' in checked ? null : { batchId, workItem };
  }

  /**
   * 막힘 없음 갈래의 손질(스펙 §4.1 ①~③). 시작 전 배치의 작업 항목을 빼고, `registered`
   * 송장을 로컬 무효화하고(E10 과 같은 `waybills.void`, 한진 접수는 건드리지 않는다), planned 면 draft 로 되돌린다.
   * 줄은 건드리지 않는다(뒤따르는 draft 취소의 몫). 다만 `revert_planned` 는 재개봉이라(D2) manifestVersion 을 +1 하고
   * 검수 흔적(inspectedQty·forced)을 지운다 — 뒤따르는 줄 줄이기의 +1 과 합쳐 planned 취소는 +2 가 된다.
   */
  private async settleForCancellation(
    shipmentId: string,
    steps: CancelSettleStep[],
    ctx: { actor: ShipmentPlanningActor; operationId: string; reason: string },
    tx: DbTx,
  ): Promise<void> {
    for (const step of steps) {
      switch (step.kind) {
        case 'exclude_unstarted': {
          const excluded = await this.withdrawals.excludeUnstarted(step.workItem, ctx.reason, tx);

          await this.auditCommand(
            tx,
            ctx.actor,
            'outbound_batch.shipment.exclude_for_cancel',
            ctx.operationId,
            ctx.reason,
            { shipmentId, workItemId: excluded.id, batchId: excluded.batchId },
          );
          break;
        }

        case 'void_waybill':
          await this.withdrawals.voidWaybillForCancel(
            shipmentId,
            {
              actorId: ctx.actor.id,
              idempotencyKey: cancellationVoidKey(ctx.operationId, shipmentId),
              reason: 'canceled',
            },
            tx,
          );
          break;

        case 'revert_planned':
          // allocation-settle: applyDraftCancellation 이 상자의 모든 줄을 맞춘다
          await transitionShipments(tx, {
            shipmentIds: [shipmentId],
            from: ['planned'],
            to: 'draft',
            stale: 'unreachable',
          });
          break;
      }
    }
  }

  private async applyDraftCancellation(
    aggregate: ShipmentAggregate,
    selected: Array<{ request: CancelShipmentOutstandingDto['lines'][number]; line: ShipmentLineRow }>,
    operationId: string,
    dto: CancelShipmentOutstandingDto,
    actor: ShipmentPlanningActor,
    origin: SalesOrderCancellationOrigin | null,
    tx: DbTx,
    operationBefore?: ShipmentManifestSnapshot,
  ): Promise<void> {
    const before = operationBefore ?? this.snapshot(aggregate);
    const shipmentId = aggregate.shipment.id;
    // 일부 취소의 manifestVersion +1(SQL 증가식 — 앞선 재개봉 D2 의 +1 을 지우지 않는다)과 원본·묘비 재계산은 문의 끝맺음이 한다.
    // 배정 맞추기는 줄 쓰기·전이가 다 끝난 뒤, 끝맺음 «전»에 문 안에서 한 번 한다 — 줄인 줄의 확정 예약이 줄 수량을 넘는 채로
    // 끝맺음의 재계산(불변식: 확정 ≤ 줄 수량)을 만나면 안 되기 때문이다. 같은 트랜잭션이라 «끝에서 한 번»과 같은 뜻이다.
    const { tombstone, cancelWholeShipment } = await editShipmentManifest(
      this.manifestDeps(),
      { shipmentIds: [shipmentId], allow: ['draft'] },
      async (writer, aggregates) => {
        const locked = lockedAggregateOf(aggregates, shipmentId);
        // 같은 줄을 문이 새로 잠근 값(최신 qty·lineVersion)으로 다시 맞춘다
        const lockedLineById = new Map(locked.lines.map((line) => [line.id, line]));
        const current = selected.map(({ request, line }) => {
          const lockedLine = lockedLineById.get(line.id);
          if (!lockedLine) throw new Error(`Shipment line ${line.id} is no longer in ${shipmentId}`);
          return { request, line: lockedLine };
        });
        const totalShipmentQty = locked.lines.reduce((total, line) => total + line.qty, 0);
        const totalCanceledQty = current.reduce((total, entry) => total + entry.request.qty, 0);
        const wholeShipment = totalShipmentQty === totalCanceledQty;
        const shrunk = await shrinkDraftLines(writer, {
          shipment: locked.shipment,
          lines: current.map(({ request, line }) => ({ line, qty: request.qty })),
          actorId: actor.id,
          wholeShipment,
        });

        const canceledByFoi = new Map<string, number>();
        for (const { request, line } of current) {
          canceledByFoi.set(
            line.fulfillmentOrderItemId,
            (canceledByFoi.get(line.fulfillmentOrderItemId) ?? 0) + request.qty,
          );
        }
        for (const [fulfillmentOrderItemId, canceledQty] of canceledByFoi) {
          await tx
            .update(wmsTables.fulfillmentOrderItems)
            .set({
              canceledQty: sql`${wmsTables.fulfillmentOrderItems.canceledQty} + ${canceledQty}`,
              updatedAt: new Date(),
            })
            .where(eq(wmsTables.fulfillmentOrderItems.id, fulfillmentOrderItemId));
        }
        await recordSupplierCancelNotices(tx, {
          origin,
          shipment: locked.shipment,
          canceled: current.map(({ request, line }) => ({ line, qty: request.qty })),
        });
        if (wholeShipment) {
          await transitionShipments(tx, {
            shipmentIds: [shipmentId],
            from: ['draft'],
            to: 'canceled',
            stale: 'unreachable',
          });
        }
        await this.settleCanceledBox(locked, tx);
        return { tombstone: shrunk.tombstone, cancelWholeShipment: wholeShipment };
      },
      tx,
    );
    if (cancelWholeShipment) {
      // 전량 취소는 줄을 옮기지 않아 문이 재계산하지 않는다 — canceled 로 바꾸고 맞춘 뒤 불변식까지 본다
      await this.reservations.recompute(shipmentId, tx);
    }

    const sourceAfter = this.snapshot(await this.loadAggregate(aggregate.shipment.id, tx));
    const members: ShipmentOperationMember[] = [
      { shipmentId: aggregate.shipment.id, role: 'source', before, after: sourceAfter },
    ];
    if (tombstone) {
      members.push({
        shipmentId: tombstone.id,
        role: 'target',
        before: null,
        after: this.snapshot(await this.loadAggregate(tombstone.id, tx)),
      });
    }
    await this.completeOperation(tx, operationId, members);
    await this.auditCommand(tx, actor, 'shipment.cancel_outstanding', operationId, dto.reason, {
      shipmentId: aggregate.shipment.id,
      canceledLines: selected.map(({ request }) => request),
      before,
      after: members.map((member) => member.after),
    });
  }

  private async lockAggregate(shipmentId: string, tx: DbTx): Promise<ShipmentAggregate> {
    return lockShipmentAggregate(tx, this.invariant, shipmentId);
  }

  private async loadAggregate(shipmentId: string, tx: DbTx): Promise<ShipmentAggregate> {
    return loadShipmentAggregate(tx, shipmentId);
  }

  private snapshot(aggregate: ShipmentAggregate): ShipmentManifestSnapshot {
    return shipmentSnapshot(aggregate);
  }

  /** 수령인 정정 패치를 문의 쓰기 도구로 옮긴다. 수령인은 송장 내용(끝맺음이 manifest +1), 비번은 아니다. */
  private async writeRecipientRevision(
    writer: ManifestWriter,
    shipmentId: string,
    revision: RecipientRevisionOutcome,
  ): Promise<void> {
    if (revision.snapshotChanged) await writer.reviseRecipient(shipmentId, revision.update.recipientSnapshot);
    if (revision.update.entrancePassword !== undefined) {
      await writer.setEntrancePassword(shipmentId, revision.update.entrancePassword);
    }
  }

  /**
   * 취소한 상자의 (창고, SKU)를 맞춘다 — 줄인 줄은 줄 수량 안으로, 묘비로 옮긴 줄과 전량 취소한 상자의 예약은 떠돌이로 풀리고
   * 놓은 재고는 같은 트랜잭션에서 다음 줄이 받는다. 키는 취소한 줄만이 아니라 그 상자의 줄 전부다: 같은 명령이 앞에서
   * planned·재계획 대기 상자를 draft 로 돌렸을 수 있고(취소 손질·대기 재개), 그러면 안 건드린 줄도 수요 줄로 돌아왔다.
   * 입점사 상자는 우리 재고를 쓰지 않으므로 맞출 것이 없다.
   */
  private async settleCanceledBox(locked: ShipmentAggregate, tx: DbTx): Promise<void> {
    const warehouseId = locked.shipment.warehouseId;
    if (warehouseId === null) return;
    const skuIds = [...new Set(locked.lines.map((line) => line.skuId))];
    await this.allocationSettler.settle(
      skuIds.map((skuId) => ({ warehouseId, skuId })),
      { kind: 'shipment', operation: 'cancel', shipmentId: locked.shipment.id },
      tx,
    );
  }

  /** 구성 편집의 문이 쓰는 의존. 클래스 필드 초기화식에서 만들지 않는다(useDefineForClassFields). */
  private manifestDeps(): ManifestEditDeps {
    return { invariant: this.invariant, reservations: this.reservations };
  }

  /**
   * 상자의 한 몫을 새 draft 상자로 옮기는 공통 몸통. `split`(운영자가 몫을 고른다)과 `splitUnreserved`(미예약 몫 전부)가 같이 쓴다.
   * 구성 편집의 문 안에서 부른다 — 잠금·버전·draft·작업 없음 검증은 부르는 쪽과 문의 몫이고, manifestVersion·예약 재계산은
   * 문의 끝맺음이 한다. 여기서는 operation 을 열고 쓰기 도구로 줄을 옮긴 뒤 배정을 맞춘다. 마무리는 문이 끝난 뒤 `completeSplit`.
   *
   * 분할은 예약 행을 옮기지 않는다 — 같은 항목 안의 채우는 순서(`fill_order`)만 정하고 수량은 맞추기가 정한다(설계 §2 ③).
   * 일부만 옮기는 줄은 새 줄이 원래 줄 뒤(기본) 또는 바로 앞(`newBoxFillsFirst`)에 선다. 통째로 옮기는 줄은 줄 id·순서·예약이 그대로 간다.
   * 맞추기는 줄 쓰기가 모두 끝난 직후, 끝맺음 «전»에 한 번 — 끝맺음의 재계산이 «확정 예약 > 줄 수량»을 거절하므로
   * 줄인 원래 줄의 넘치는 예약은 그 전에 새 줄로 넘어가야 한다.
   */
  private async applySplit(
    tx: DbTx,
    writer: ManifestWriter,
    args: {
      aggregate: ShipmentAggregate;
      selected: Array<{ move: ShipmentSplitMoveDto; line: ShipmentAggregate['lines'][number] }>;
      newBoxFillsFirst: boolean;
      operation: 'split' | 'split-unreserved';
      actor: ShipmentPlanningActor;
      meta: ShipmentCommandReasonDto;
      resolvedReason: ResolvedOperationReason;
      idempotencyKey: string;
      requestHash: string;
    },
  ): Promise<{ operationId: string; shipmentId: string; targetId: string; before: ShipmentManifestSnapshot }> {
    const { aggregate, selected, newBoxFillsFirst, actor, meta, resolvedReason, idempotencyKey, requestHash } = args;
    const shipmentId = aggregate.shipment.id;
    const before = this.snapshot(aggregate);
    const operation = await this.createOperation(
      tx,
      'split',
      actor,
      resolvedReason,
      meta.csCaseId,
      meta.note,
      idempotencyKey,
      requestHash,
      before,
    );
    const target = await writer.createShipment({
      owner: shipmentOwnerOf(aggregate.shipment),
      status: 'draft',
      shippingProfileId: aggregate.shipment.shippingProfileId,
      recipientSnapshot: aggregate.shipment.recipientSnapshot,
      // 분할된 상자도 같은 문 앞에 선다 — 비번을 안 물려주면 이 상자의 송장에만
      // 현관 정보가 빠진 채 나가고 기사가 문을 못 연다. 주소를 복사하면서 비번을
      // 빠뜨리는 것이 정확히 그 사고다.
      entrancePassword: aggregate.shipment.entrancePassword,
      // 입점사 상자를 나누면 넘김 기록을 물려받는다(N7). 창고 상자는 NULL 이다.
      supplierHandoffId: aggregate.shipment.supplierHandoffId,
      openedBy: actor.id,
      openedAt: new Date(),
    });

    let wholeLineReservationMove = false;
    for (const { move, line } of selected) {
      if (move.qty === line.qty) {
        // 예약 행은 줄에 붙어 함께 간다 — 맞추기가 옮길 것이 없어 버전을 올리지 않으므로 여기서 올린다
        await writer.moveLine(line.id, shipmentId, target.id);
        wholeLineReservationMove ||= line.reservedQty > 0;
        continue;
      }

      const order = fillOrderForSplit(
        await this.itemFillOrders(line.fulfillmentOrderItemId, tx),
        line.id,
        newBoxFillsFirst,
      );
      if (order.shifted.length > 0) await writer.setFillOrders(line.fulfillmentOrderItemId, order.shifted);
      await writer.setLineQty(line.id, shipmentId, line.qty - move.qty);
      await writer.addLine(target.id, {
        fulfillmentOrderItemId: line.fulfillmentOrderItemId,
        skuId: line.skuId,
        qty: move.qty,
        createdFromLineId: line.id,
        fillOrder: order.newLineFillOrder,
      });
    }

    if (wholeLineReservationMove) {
      await this.reservations.bumpReservationVersions([shipmentId, target.id], tx);
    }
    const warehouseId = aggregate.shipment.warehouseId;
    if (warehouseId !== null) {
      const skuIds = [...new Set(selected.map(({ line }) => line.skuId))];
      await this.allocationSettler.settle(
        skuIds.map((skuId) => ({ warehouseId, skuId })),
        { kind: 'shipment', operation: args.operation, shipmentId },
        tx,
      );
    }
    return { operationId: operation.id, shipmentId, targetId: target.id, before };
  }

  /** 한 항목의 줄 전부(어느 상자든)의 채우는 순서 — 분할이 새 줄의 자리를 정한다. 문이 그 항목의 줄을 잠그고 있다 */
  private async itemFillOrders(fulfillmentOrderItemId: string, tx: DbTx): Promise<ItemLineFillOrder[]> {
    return tx
      .select({ lineId: wmsTables.shipmentLines.id, fillOrder: wmsTables.shipmentLines.fillOrder })
      .from(wmsTables.shipmentLines)
      .where(eq(wmsTables.shipmentLines.fulfillmentOrderItemId, fulfillmentOrderItemId));
  }

  /** 분할의 마무리 — 문의 끝맺음(manifestVersion·재계산) 뒤의 상태로 operation·감사·응답을 쓴다. */
  private async completeSplit(
    tx: DbTx,
    applied: { operationId: string; shipmentId: string; targetId: string; before: ShipmentManifestSnapshot },
    actor: ShipmentPlanningActor,
    meta: ShipmentCommandReasonDto,
    action: 'shipment.split' | 'shipment.split_unreserved',
  ) {
    const { operationId, shipmentId, targetId, before } = applied;
    const sourceAfter = await this.loadAggregate(shipmentId, tx);
    const targetAfter = await this.loadAggregate(targetId, tx);
    const sourceSnapshot = this.snapshot(sourceAfter);
    const targetSnapshot = this.snapshot(targetAfter);
    await this.completeOperation(tx, operationId, [
      { shipmentId, role: 'source', before, after: sourceSnapshot },
      { shipmentId: targetId, role: 'target', before: null, after: targetSnapshot },
    ]);
    await this.auditCommand(tx, actor, action, operationId, meta.reason, {
      sourceShipmentId: shipmentId,
      targetShipmentId: targetId,
      before,
      after: { source: sourceSnapshot, target: targetSnapshot },
    });

    const response = { operationId, source: sourceSnapshot, target: targetSnapshot };
    return { response, resourceType: 'shipment', resourceId: targetId, operationId };
  }

  private async createOperation(
    tx: DbTx,
    type: ShipmentOperationType,
    actor: ShipmentPlanningActor,
    reason: ResolvedOperationReason,
    csCaseId: string | undefined,
    note: string | undefined,
    idempotencyKey: string,
    requestHash: string,
    before: ShipmentManifestSnapshot,
  ) {
    return createShipmentOperation(tx, {
      type,
      actorId: actor.id,
      reason: reason.reason,
      reasonCode: reason.reasonCode,
      requestChannel: reason.requestChannel,
      csCaseId: csCaseId ?? null,
      note: note ?? null,
      idempotencyKey,
      requestHash,
      before,
    });
  }

  private async completeOperation(tx: DbTx, operationId: string, members: ShipmentOperationMember[]): Promise<void> {
    await completeShipmentOperation(tx, operationId, members);
  }

  private async auditCommand(
    tx: DbTx,
    actor: ShipmentPlanningActor,
    action: string,
    operationId: string,
    reason: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.logUserActionRequired(
      action,
      'fulfillment',
      `${action} operation ${operationId}`,
      { userId: actor.id },
      { operationId, reason, ...metadata },
      tx,
    );
  }

  private async confirmedReservationQtyByLine(lineIds: string[], tx: DbTx): Promise<Map<string, number>> {
    return selectConfirmedReservationQtyByLine(tx, lineIds);
  }

  private async assertNoActiveWaybill(shipmentId: string, tx: DbTx): Promise<void> {
    await assertShipmentHasNoActiveWaybill(tx, shipmentId);
  }

  private async assertNoCustodyOrActiveWork(aggregate: ShipmentAggregate, tx: DbTx): Promise<void> {
    await assertShipmentHasNoCustodyOrActiveWork(tx, aggregate);
  }

  private async markActiveWorkItemWaitingForCancellation(
    shipmentId: string,
    operationId: string,
    tx: DbTx,
  ): Promise<void> {
    const [workItem] = await tx
      .select({
        id: wmsTables.outboundBatchWorkItems.id,
        waitingOperationId: wmsTables.outboundBatchWorkItems.waitingOperationId,
      })
      .from(wmsTables.outboundBatchWorkItems)
      .where(
        and(
          eq(wmsTables.outboundBatchWorkItems.shipmentId, shipmentId),
          inArray(wmsTables.outboundBatchWorkItems.status, [...ACTIVE_WORK_ITEM_STATUSES]),
        ),
      )
      .orderBy(asc(wmsTables.outboundBatchWorkItems.id))
      .limit(1)
      .for('update');
    if (!workItem) return;
    if (workItem.waitingOperationId && workItem.waitingOperationId !== operationId) {
      throw this.conflict(
        'CANCELLATION_WORK_ITEM_ALREADY_WAITING',
        `Work item ${workItem.id} already waits for operation ${workItem.waitingOperationId}`,
      );
    }
    await tx
      .update(wmsTables.outboundBatchWorkItems)
      .set({ waitingOperationId: operationId, updatedAt: new Date() })
      .where(eq(wmsTables.outboundBatchWorkItems.id, workItem.id));
  }

  private async assertPlanProfile(aggregate: ShipmentAggregate, requestedProfileId: string, tx: DbTx): Promise<void> {
    const skuRows = await tx
      .select({
        id: wmsTables.skus.id,
        stockType: wmsTables.skus.stockType,
        profileId: wmsTables.skus.deliveryProfileId,
      })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, uniqueSorted(aggregate.lines.map((line) => line.skuId))));
    if (skuRows.some((sku) => sku.stockType === 'drop_shipped')) {
      throw this.conflict('SHIPMENT_DROP_SHIP_NOT_SUPPORTED', 'Drop-shipped SKU cannot enter V2 planning');
    }
    const profiles = uniqueSorted(skuRows.flatMap((sku) => (sku.profileId ? [sku.profileId] : [])));
    if (skuRows.some((sku) => !sku.profileId) || profiles.length !== 1 || profiles[0] !== requestedProfileId) {
      throw this.conflict(
        'SHIPMENT_PROFILE_INCOMPATIBLE',
        'All shipment lines must have one matching shipping profile',
      );
    }
    const [profile] = await tx
      .select()
      .from(wmsTables.deliveryProfiles)
      .where(eq(wmsTables.deliveryProfiles.id, requestedProfileId))
      .limit(1);
    if (!profile) throw new NotFoundException(`Shipping profile ${requestedProfileId} not found`);
    const modes = uniqueSorted(aggregate.lines.map((line) => line.fulfillmentMode ?? 'in_house'));
    const supportedFulfillmentModes = profile.supportedFulfillmentModes;
    if (!supportedFulfillmentModes || modes.some((mode) => !supportedFulfillmentModes.includes(mode as never))) {
      throw this.conflict('SHIPMENT_PROFILE_INCOMPATIBLE', 'Shipping profile does not support the fulfillment mode');
    }
    const requiredSnapshots = [profile.senderSnapshot, profile.originAddressSnapshot, profile.returnAddressSnapshot];
    if (
      requiredSnapshots.some(
        (snapshot) =>
          !snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) || !Object.keys(snapshot).length,
      ) ||
      !profile.carrierAccountRef?.trim()
    ) {
      throw this.conflict(
        'SHIPMENT_PROFILE_CONFIGURATION_INCOMPLETE',
        'Shipping profile requires sender, origin, return and carrier account execution configuration',
      );
    }
  }

  private async assertFullyReserved(aggregate: ShipmentAggregate, tx: DbTx): Promise<void> {
    const confirmed = await this.confirmedReservationQtyByLine(
      aggregate.lines.map((line) => line.id),
      tx,
    );
    const incomplete = aggregate.lines.filter((line) => (confirmed.get(line.id) ?? 0) !== line.qty);
    if (incomplete.length) {
      throw this.conflict(
        'SHIPMENT_NOT_FULLY_RESERVED',
        `Under-reserved lines: ${incomplete.map((line) => line.id).join(',')}`,
      );
    }
  }

  // 드레인 중 셀메이트가 내보내는 주문의 상자는 앱이 확정하지 않는다 — 이중 출고(#1412)
  private async assertNotHandedOverToSellmate(shipmentId: string, tx: DbTx): Promise<void> {
    if ((await loadSellmateShipmentIds(tx, [shipmentId])).has(shipmentId)) {
      throw this.conflict(
        'SHIPMENT_HANDED_OVER_TO_SELLMATE',
        `Shipment ${shipmentId} belongs to an order Sellmate ships`,
      );
    }
  }

  private async assertTrustedExternalLineIdentity(aggregate: ShipmentAggregate, tx: DbTx): Promise<void> {
    const origins = await this.loadSalesOrderLineOrigins(aggregate.lines, tx);
    // 교환 줄(K8 PR11)은 Medusa 품목 id 를 정산 사실이 나중에 채운다 — 선발송·정산 전 출고가 그 id 를 기다리지 않는다.
    // 채널 발송 이벤트는 교환 줄을 싣지 않는다(dispatch-effects). 채널 품목 id 가 이미 있으면 같은 신뢰 검사를 받는다
    const invalid = origins.filter(isUntrustedExternalLine);
    if (invalid.length) {
      throw this.conflict(
        'SHIPMENT_CHANNEL_LINE_IDENTITY_UNTRUSTED',
        `Untrusted external line identity: ${invalid.map((line) => line.salesOrderLineId).join(',')}`,
      );
    }
  }

  private async loadSalesOrderLineOrigins(
    lines: ShipmentLineRow[],
    tx: DbTx,
  ): Promise<
    Array<{
      salesOrderLineId: string;
      salesOrderId: string;
      salesChannel: string;
      channelOrderId: string;
      displayOrderNo: string | null;
      channelOrderItemId: string | null;
      channelProductId: string | null;
      exchangeReturnLineId: string | null;
      extraSendReason: string | null;
    }>
  > {
    const ids = uniqueSorted(lines.flatMap((line) => (line.salesOrderLineId ? [line.salesOrderLineId] : [])));
    if (!ids.length) return [];
    const idList = sql.join(
      ids.map((id) => sql`${id}`),
      sql`, `,
    );
    const rows = await tx.execute(sql`
      SELECT sol.id::text AS "salesOrderLineId",
             so.id::text AS "salesOrderId",
             so.sales_channel::text AS "salesChannel",
             so.channel_order_id AS "channelOrderId",
             so.display_order_no AS "displayOrderNo",
             sol.channel_order_item_id AS "channelOrderItemId",
             sol.channel_product_id AS "channelProductId",
             sol.exchange_return_line_id::text AS "exchangeReturnLineId",
             sol.extra_send_reason AS "extraSendReason"
        FROM sales_order_lines sol
        JOIN sales_orders so ON so.id = sol.sales_order_id
       WHERE sol.id::text IN (${idList})
       ORDER BY sol.id
    `);
    return rows as unknown as Array<{
      salesOrderLineId: string;
      salesOrderId: string;
      salesChannel: string;
      channelOrderId: string;
      displayOrderNo: string | null;
      channelOrderItemId: string | null;
      channelProductId: string | null;
      exchangeReturnLineId: string | null;
      extraSendReason: string | null;
    }>;
  }

  private async loadOrderRecipientSnapshots(aggregate: ShipmentAggregate, tx: DbTx): Promise<unknown[]> {
    const ids = uniqueSorted(aggregate.lines.flatMap((line) => (line.salesOrderId ? [line.salesOrderId] : [])));
    if (!ids.length) return [];
    const rows = await tx
      .select({ shippingAddress: wmsTables.salesOrders.shippingAddress })
      .from(wmsTables.salesOrders)
      .where(inArray(wmsTables.salesOrders.id, ids));
    return rows.map((row) => row.shippingAddress);
  }

  private assertRecipientComplete(value: unknown): void {
    const missing = missingRecipientFields(value);

    if (missing.length) {
      throw this.conflict('SHIPMENT_RECIPIENT_INCOMPLETE', `Missing recipient fields: ${missing.join(',')}`);
    }
  }

  private assertShipmentVersion(shipment: ShipmentRow, manifestVersion: number, reservationVersion?: number): void {
    assertPositiveSafeInteger('expectedManifestVersion', manifestVersion);
    if (shipment.manifestVersion !== manifestVersion) {
      throw this.conflict('SHIPMENT_STALE_MANIFEST_VERSION', `Shipment ${shipment.id} manifest has changed`);
    }
    if (reservationVersion !== undefined && shipment.reservationVersion !== reservationVersion) {
      throw this.conflict('SHIPMENT_STALE_RESERVATION_VERSION', `Shipment ${shipment.id} reservations have changed`);
    }
  }

  private pendingCancellationIntent(value: unknown): PendingCancellationIntent {
    const record = value as { pendingIntent?: PendingCancellationIntent } | null;
    if (!record?.pendingIntent || record.pendingIntent.kind !== 'cancel_outstanding') {
      throw this.conflict('CANCELLATION_PENDING_INTENT_MISSING', 'Pending cancellation intent is missing');
    }
    return record.pendingIntent;
  }

  private async completedCancellationResponse(operationId: string, tx: DbTx): Promise<CancelResponse> {
    const [command] = await tx
      .select({ response: wmsTables.fulfillmentCommandRequests.responseSnapshot })
      .from(wmsTables.fulfillmentCommandRequests)
      .where(eq(wmsTables.fulfillmentCommandRequests.operationId, operationId))
      .limit(1);
    if (!command?.response) {
      throw this.conflict('CANCELLATION_COMMAND_RESULT_MISSING', 'Completed cancellation result is missing');
    }
    return command.response as CancelResponse;
  }

  private assertNoDuplicateIds(ids: string[], label: string): void {
    if (new Set(ids).size !== ids.length) throw new BadRequestException(`Duplicate ${label} ID`);
  }

  private assertReason(reason: string): void {
    if (typeof reason !== 'string' || !reason.trim()) {
      throw new BadRequestException('reason must be a non-blank string');
    }
  }

  private requirePermission(actor: ShipmentPlanningActor, permission: FulfillmentPermission): void {
    if (!this.checkpoints.check('fulfillment.planning_scope', authzSubjectOf(actor), [permission])) {
      throw new ForbiddenException(`Missing required scope: ${permission}`);
    }
  }

  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, message });
  }
}
