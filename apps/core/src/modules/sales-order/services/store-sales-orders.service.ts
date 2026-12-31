import { BadRequestException, ForbiddenException, Injectable, Logger, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { InjectTypedDb } from '@app/db';
import { and, desc, eq, inArray, isNotNull, isNull, ne, notInArray, sql } from 'drizzle-orm';
import { inventorySchema, inventoryTables } from '../../inventory/schema/inventory.schema';
import { digitalAssetOwnerships } from '../../library/schema/library.schema';
import { WAYBILL_TERMINAL_STATUSES } from '../../fulfillment/waybill/waybill.constants';
import {
  RefundSummaryDto,
  ShipmentProgressDto,
  StoreCancelOrderDto,
  StoreCancelUnavailableReason,
  StoreClaimStatus,
  StoreOrderAction,
  StoreOrderActionsResponseDto,
  StoreRefundStatus,
  type StoreFulfillmentStatus,
} from '../dto/store-order-actions.dto';
import { PrintOrderReader } from '../../print-order/services/print-order.reader';
import { isLivePrint } from '../../print-order/services/print-order-board.rules';
import { PrintNeedsPartialCancelError } from '../../print-order/services/print-order-cancellation.manager';
import { type PrintOrderRow } from '../../print-order/schema/print-order.schema';
import {
  StoreOrderTrackingResponseDto,
  StoreParcelItemDto,
  StoreReturnProgressResponseDto,
  StoreShipmentDto,
  type StoreOrderTrackingStatus,
} from '../dto/store-order-tracking.dto';
import { channelRefundStatus, manualTransferOf, needsTransferCheck } from './channel-refund-status';
import { WalletRefundClient } from './wallet-refund.client';
import { CancellationRefundManager } from '../cancellation-refund/cancellation-refund.manager';
import { REFUND_REQUESTED, REFUND_WAIVED } from '../cancellation-refund/cancellation-refund.types';
import { ChannelCancelRequestService } from '../channel-cancel-request/channel-cancel-request.service';
import { channelsWhere } from '../order-cancellation/channel-cancellation-capability';
import { OrderCancellation } from '../order-cancellation/order-cancellation';
import type { CancelRequestStatus } from '../channel-cancel-request/channel-cancel-request.types';
import { isPickingStarted, shipmentProgressOf, PhaseFoRow, FulfillmentPhaseInput } from './fulfillment-phase';
import { supplierShipmentStage, type SupplierShipmentStage } from '../../fulfillment/shipment/supplier-shipment-stage';
import type { ShipmentStatus } from '../../fulfillment/shipment/shipment-transitions';
import {
  readOrderFulfillmentPhases,
  type OrderFulfillmentPhase,
} from '../line-quantities/order-fulfillment-phase.reader';
import { CUSTOMER_RETURN_ACTIVE_STATUSES } from '../line-quantities/claim-statuses';
import { readParcelClaimEligibility } from '../line-quantities/parcel-claim-eligibility.reader';
import { hasExchangeableParcel } from '../internal/return-eligibility';
import { printLineSql } from '../../product-matching/line-composition/line-resolved.sql';
import { selfCancelBlock, SelfCancelBlock } from './self-cancel-block';
import { lineRemainingSql } from '../line-quantities/line-quantities.sql';
import { partialShipmentOf, type ShippedOrderItem } from '../sellmate-waybill/sellmate-waybill-items.rules';
import { CARRIER_CODE_ALIASES, CARRIER_NAME_BY_CODE } from '../../fulfillment/waybill/carrier/carrier-names';
import type { RequestChannel } from '../../fulfillment/shipment/shipment-operation-reasons';

type SalesOrderRow = typeof inventoryTables.salesOrders.$inferSelect;

/** 송장 업로드를 시작한 날. 그 전에 나간 주문은 송장이 없어도 보낸 주문이다 */
const WAYBILL_UPLOAD_STARTED_AT = new Date('2026-12-04T00:00:00+09:00');

type CustomerFulfillment = { status: StoreFulfillmentStatus; shippedItems?: ShippedOrderItem[] };

type AdminCancelResult =
  | { status: string; refundStatus: string; refundEstimateAmount?: number; manualReason?: string | null }
  | { requestId: string; status: CancelRequestStatus; scope: 'full' | 'partial'; convertedFromFull: boolean };

const CHANNEL_CANCEL_URLS: Record<string, { cancelUrl: string; returnUrl: string }> = {
  naver: {
    cancelUrl: 'https://smartstore.naver.com/my/orders',
    returnUrl: 'https://smartstore.naver.com/my/orders',
  },
  coupang: {
    cancelUrl: 'https://mc.coupang.com/ssr/desktop/order/list',
    returnUrl: 'https://mc.coupang.com/ssr/desktop/order/list',
  },
};

const VALID_REFUND_STATUSES = new Set<StoreRefundStatus>([
  'none',
  'pending',
  'manual_pending',
  'succeeded',
  'failed',
  'delayed',
  'transfer_pending',
]);

/**
 * 환불 링크의 저장값을 스토어프론트 상태로 옮긴다.
 * requested(요청만 하고 결과 대기)는 고객에겐 진행 중이라 pending, waived(환불 안 함 결정)는 보일 환불이 없어 none.
 * 모르는 값은 기존대로 pending.
 */
export function storeRefundStatusOf(stored: unknown): StoreRefundStatus {
  if (stored === REFUND_REQUESTED) return 'pending';
  if (stored === REFUND_WAIVED) return 'none';
  return typeof stored === 'string' && VALID_REFUND_STATUSES.has(stored as StoreRefundStatus)
    ? (stored as StoreRefundStatus) // Set 멤버십으로 좁힌 값
    : 'pending';
}

@Injectable()
export class StoreSalesOrdersService {
  private readonly logger = new Logger(StoreSalesOrdersService.name);

  constructor(
    @InjectTypedDb<typeof inventorySchema>()
    private readonly db: { db: import('drizzle-orm/postgres-js').PostgresJsDatabase<typeof inventorySchema> },
    private readonly walletRefundClient: WalletRefundClient,
    private readonly cancelRequests: ChannelCancelRequestService,
    private readonly printOrders: PrintOrderReader,
    private readonly cancellation: OrderCancellation,
    private readonly cancellationRefund: CancellationRefundManager,
  ) {}

  // ── 공개 메서드: Core SO UUID 기반 ──────────────────────────────────────

  async getActions(orderId: string, customerId: string): Promise<StoreOrderActionsResponseDto> {
    const so = await this.findSoOrThrow({ id: orderId }, customerId);
    return this.buildActionsView(so);
  }

  /**
   * Wallet 무통장 환불신청 가드용 — 이 wallet intent 로 결제한 본인 주문에
   * 다운로드(exercise)된 디지털 상품이 있는지. 주문을 못 찾으면 false(가드 미적용).
   */
  async hasExercisedDigitalByWalletIntent(walletIntentId: string, customerId: string): Promise<boolean> {
    const so = await this.db.db
      .select({ id: inventoryTables.salesOrders.id })
      .from(inventoryTables.salesOrders)
      .where(
        and(
          eq(inventoryTables.salesOrders.walletIntentId, walletIntentId),
          eq(inventoryTables.salesOrders.customerId, customerId),
        ),
      )
      .limit(1)
      .then((r) => r[0]);
    if (!so) return false;
    return this.hasExercisedDigitalAsset(so.id);
  }

  async cancelRequest(
    orderId: string,
    customerId: string,
    dto: StoreCancelOrderDto,
    fulfillmentCommandContext?: { idempotencyKey: string; actorId: string; actorRoles: string[] },
  ): Promise<StoreOrderActionsResponseDto> {
    const so = await this.findSoOrThrow({ id: orderId }, customerId);
    return this.processCancelRequest(so, customerId, dto, fulfillmentCommandContext);
  }

  /**
   * 관리자 취소 — 커널 한 번. 채널(Medusa) 주문은 채널에 낸 취소 요청(#1016 35번), core 가 돈을 쥔 주문은 core 취소 +
   * «환불 결정 전» 기록(K7 PR4, D2 — Wallet 을 부르지 않는다. 환불은 관리자가 목록에서 결정한다). 응답 모양은 지금 그대로다.
   */
  async adminCancelRequest(
    orderId: string,
    dto: {
      reasonCode?: string;
      requestChannel?: RequestChannel;
      reasonDetail?: string;
      lines?: Array<{ salesOrderLineId: string; quantity: number }>;
      alreadyRefundedAmount?: number;
      fulfillmentCommandContext?: { idempotencyKey: string; actorId: string; actorRoles: string[] };
    },
  ): Promise<AdminCancelResult> {
    const so = await this.findSoOrThrow({ id: orderId });
    const ctx = dto.fulfillmentCommandContext;
    const outcome = await this.cancellation.request({
      // 컨텍스트가 없으면 키도 없어 커널이 400 으로 막는다 — 빈 actorId 는 어디에도 쓰이지 않는다
      requester: { kind: 'operator', actorId: ctx?.actorId ?? '' },
      actorRoles: ctx?.actorRoles ?? [],
      salesOrderId: so.id,
      sourceKey: ctx?.idempotencyKey,
      reasonCode: dto.reasonCode,
      ...(dto.requestChannel ? { requestChannel: dto.requestChannel } : {}),
      reasonDetail: dto.reasonDetail,
      ...(dto.lines ? { lines: dto.lines } : {}),
      ...(dto.alreadyRefundedAmount !== undefined ? { alreadyRefundedAmount: dto.alreadyRefundedAmount } : {}),
    });
    switch (outcome.kind) {
      case 'channel_request': {
        const { view } = outcome;
        return {
          requestId: view.id,
          status: view.status,
          scope: view.scope,
          convertedFromFull: view.convertedFromFull,
        };
      }
      case 'replayed':
        // 같은 키의 첫 취소가 이미 적용됐다 — 그 주문의 지금 환불 상태로 답한다
        return { status: so.status, refundStatus: (await this.buildActionsView(so)).refundStatus };
      case 'applied': {
        const refreshed = await this.findSoOrThrow({ id: orderId });
        const { refundStatus, refundEstimateAmount, manualReason } = outcome.refund;
        return {
          status: refreshed.status,
          refundStatus,
          ...(refundEstimateAmount !== undefined ? { refundEstimateAmount } : {}),
          ...(manualReason !== undefined ? { manualReason } : {}),
        };
      }
    }
  }

  /**
   * 무통장 환불 승인 전 확인. 살아 있는 인쇄 줄이 있으면 승인을 막고 부분 취소로 보낸다 — 인쇄는 건드리지 않는다.
   * 판매주문이 아직 없으면 통과시킨다: 환불 신청된 주문은 수집기가 일부러 수집하지 않고(refund_status=requested),
   * 환불 뒤에는 종료 상태라 계속 수집되지 않는다. 여기서 막으면 기다려도 풀리지 않는다
   */
  async printGateByWalletIntent(intentId: string): Promise<{ ok: true }> {
    if ((await this.printStatusByWalletIntent(intentId)).hasActivePrint) throw new PrintNeedsPartialCancelError();
    return { ok: true };
  }

  /**
   * 결제 상세가 환불·결제취소를 막을지 정한다. 취소되지 않은 인쇄 행이 있으면 true —
   * 아직 안 보낸 실패·미지원 행도 운영자가 재전송하면 제작되므로 막는다.
   * channelOrderId 는 막았을 때 주문내역 부분 취소로 보내는 링크용이다
   */
  async printStatusByWalletIntent(
    intentId: string,
  ): Promise<{ hasActivePrint: boolean; channelOrderId: string | null; salesOrderId: string | null }> {
    const so = await this.findMedusaOrderIdByIntent(intentId);
    if (!so) return { hasActivePrint: false, channelOrderId: null, salesOrderId: null };
    const rows = await this.printOrders.forSalesOrder(so.id);
    return { hasActivePrint: rows.some(isLivePrint), channelOrderId: so.channelOrderId, salesOrderId: so.id };
  }

  private async findMedusaOrderIdByIntent(
    intentId: string,
  ): Promise<{ id: string; channelOrderId: string } | undefined> {
    return this.db.db
      .select({ id: inventoryTables.salesOrders.id, channelOrderId: inventoryTables.salesOrders.channelOrderId })
      .from(inventoryTables.salesOrders)
      .where(
        and(
          eq(inventoryTables.salesOrders.walletIntentId, intentId),
          inArray(
            inventoryTables.salesOrders.salesChannel,
            channelsWhere((c) => c.cancelledByWalletRefundApproval),
          ),
        ),
      )
      .limit(1)
      .then((r) => r[0]);
  }

  /**
   * Wallet 에서 이미 환불이 완료된 결제(무통장 환불신청 승인 등)의 주문 취소를 «요청»한다.
   * core→wallet 재환불은 없다. walletIntentId 로 medusa 주문을 찾으며,
   * 없거나(직접결제 등) 이미 취소/출고면 멱등 처리한다.
   * opts.amount 는 무시한다(환불액은 wallet·Medusa 장부가 안다) — 호출부 호환으로 매개변수만 남긴다.
   */
  async cancelByWalletIntentAfterRefund(
    intentId: string,
    opts: { reasonCode?: string; amount?: number } = {},
  ): Promise<{ status: string; skipped?: string; requestId?: string }> {
    const so = await this.db.db
      .select()
      .from(inventoryTables.salesOrders)
      .where(
        and(
          eq(inventoryTables.salesOrders.walletIntentId, intentId),
          inArray(
            inventoryTables.salesOrders.salesChannel,
            channelsWhere((c) => c.cancelledByWalletRefundApproval),
          ),
        ),
      )
      .limit(1)
      .then((r) => r[0]);

    if (!so) return { status: 'skipped', skipped: 'no_sales_order' };
    if (so.status === 'cancelled') return { status: 'cancelled', skipped: 'already_cancelled' };
    if (so.status === 'shipped' || so.status === 'delivered') {
      this.logger.warn(
        `[cancelByWalletIntentAfterRefund] SO ${so.id} already ${so.status} (intent=${intentId}). 환불은 완료됐으나 출고 이후라 취소 스킵.`,
      );
      return { status: so.status, skipped: 'already_shipped' };
    }

    // 전체취소 확정 + 안 보낸 인쇄 붙잡기 → 커밋 뒤 인쇄 멈춤(record) 순서는 커널이 안다
    const view = await this.cancellation.noticeWalletRefundApproval({
      salesOrderId: so.id,
      intentId,
      reasonCode: opts.reasonCode ?? 'CUSTOMER_REFUND_REQUEST',
    });
    this.logger.log(
      `[cancelByWalletIntentAfterRefund] SO ${so.id} cancel requested (intent=${intentId}, request=${view.id})`,
    );
    return { status: view.status, requestId: view.id };
  }

  /** 운영자 수동 환불 완료 확인 — 규칙은 CancellationRefundManager 가 소유한다 */
  adminManualRefundComplete(
    orderId: string,
    dto: { adminNote?: string; refundLinkId?: string },
  ): Promise<{ refundStatus: string; completionType: string }> {
    return this.cancellationRefund.completeManually(orderId, dto);
  }

  /** 취소 주문의 환불 재시도 — 규칙은 CancellationRefundManager 가 소유한다 */
  retryWalletRefund(orderId: string): Promise<{ refundStatus: string }> {
    return this.cancellationRefund.retry(orderId);
  }

  /** 운영자 «환불 안 함» 결정 — 규칙은 CancellationRefundManager 가 소유한다 */
  adminWaiveRefund(
    orderId: string,
    dto: { adminNote?: string; refundLinkId?: string },
  ): Promise<{ refundStatus: 'waived' }> {
    return this.cancellationRefund.waive(orderId, dto);
  }

  // ── 공개 메서드: Medusa channelOrderId 기반 ─────────────────────────────

  async getActionsByChannelOrder(channelOrderId: string, customerId: string): Promise<StoreOrderActionsResponseDto> {
    const so = await this.findSoOrThrow({ channelOrderId, salesChannel: 'medusa' }, customerId);
    return this.buildActionsView(so);
  }

  /**
   * 주문목록 페이지용 배치 조회
   */
  async getActionsByChannelOrderBatch(
    channelOrderIds: string[],
    customerId: string,
  ): Promise<StoreOrderActionsResponseDto[]> {
    if (channelOrderIds.length === 0) return [];

    const sos = await this.db.db
      .select()
      .from(inventoryTables.salesOrders)
      .where(
        and(
          inArray(inventoryTables.salesOrders.channelOrderId, channelOrderIds),
          eq(inventoryTables.salesOrders.salesChannel, 'medusa'),
          eq(inventoryTables.salesOrders.customerId, customerId),
        ),
      );

    // 진행 단계는 주문 id 전체로 한 번에 읽는다. 나머지는 SO당 select 0~3개 × 페이지(≤100건 제한) Promise.all.
    // 정산이 끝난 채널 취소가 있는 SO는 wallet GET 도 1회 더 한다(2초 시간 초과, 실패 = 모름). 더 느려지면 buildActionsView 쿼리 배치화.
    const phases = await readOrderFulfillmentPhases(
      this.db.db,
      sos.map((so) => so.id),
    );
    const withLiveUpload = await this.loadLiveSellmateUploadOrderIds(sos.map((so) => so.id));
    return Promise.all(
      sos.map((so) => {
        const phase = phases.get(so.id);
        if (!phase) throw new Error(`Fulfillment phase missing for sales order ${so.id}`);
        return this.buildActionsView(so, undefined, phase, withLiveUpload.has(so.id));
      }),
    );
  }

  async cancelRequestByChannelOrder(
    channelOrderId: string,
    customerId: string,
    dto: StoreCancelOrderDto,
    fulfillmentCommandContext?: { idempotencyKey: string; actorId: string; actorRoles: string[] },
  ): Promise<StoreOrderActionsResponseDto> {
    const so = await this.findSoOrThrow({ channelOrderId, salesChannel: 'medusa' }, customerId);
    return this.processCancelRequest(so, customerId, dto, fulfillmentCommandContext);
  }

  // ── Private 헬퍼 ─────────────────────────────────────────────────────────

  private async findSoOrThrow(
    lookup: { id: string } | { channelOrderId: string; salesChannel: string },
    customerId?: string,
  ): Promise<SalesOrderRow> {
    const where =
      'id' in lookup
        ? eq(inventoryTables.salesOrders.id, lookup.id)
        : and(
            eq(inventoryTables.salesOrders.channelOrderId, lookup.channelOrderId),
            eq(inventoryTables.salesOrders.salesChannel, lookup.salesChannel as 'medusa'),
          );

    const so = await this.db.db
      .select()
      .from(inventoryTables.salesOrders)
      .where(where)
      .limit(1)
      .then((r) => r[0]);

    if (!so) throw new NotFoundException('주문을 찾을 수 없습니다.');
    if (customerId !== undefined && so.customerId !== customerId)
      throw new ForbiddenException('본인 주문만 접근할 수 있습니다.');
    return so;
  }

  /**
   * 이 주문으로 발급된 디지털 상품 중 한 번이라도 다운로드(exercise)된 것이 있는지.
   * 다운로드된 파일은 회수가 불가하므로 고객 셀프 취소/환불을 막는다 (revoke 된 건 제외).
   *
   * TODO: 라인 단위 부분취소/부분환불이 가능해지면 이 가드는 삭제한다.
   * 지금은 주문 단위로만 취소가 되기 때문에, 혼합 주문(실물+디지털)에서 디지털 하나를
   * 받았다는 이유로 실물까지 취소를 막는 과잉 차단이다. 부분취소가 생기면 "다운로드한
   * 디지털 라인만 취소 대상에서 제외" 로 바뀌어야 한다.
   * 같이 지울 것: cancelUnavailableReason='digital_downloaded' (dto + storefront i18n
   * `mypage.order.actions.cancelUnavailable.digital_downloaded`), wallet 의
   * CoreDigitalGuardClient 및 그 호출부.
   */
  private async hasNonPrintLine(salesOrderId: string): Promise<boolean> {
    const row = await this.db.db
      .select({ id: inventoryTables.salesOrderLines.id })
      .from(inventoryTables.salesOrderLines)
      .where(and(eq(inventoryTables.salesOrderLines.salesOrderId, salesOrderId), sql`NOT ${printLineSql()}`))
      .limit(1)
      .then((r) => r[0]);
    return !!row;
  }

  private async hasExercisedDigitalAsset(salesOrderId: string): Promise<boolean> {
    const row = await this.db.db
      .select({ id: digitalAssetOwnerships.id })
      .from(digitalAssetOwnerships)
      .where(
        and(
          eq(digitalAssetOwnerships.salesOrderId, salesOrderId),
          isNotNull(digitalAssetOwnerships.exercisedAt),
          isNull(digitalAssetOwnerships.revokedAt),
        ),
      )
      .limit(1)
      .then((r) => r[0]);
    return !!row;
  }

  private async buildActionsView(
    so: SalesOrderRow,
    overrideRefundStatus?: StoreRefundStatus,
    /** 일괄 조회가 미리 읽어 온 단계. 없으면(단건 경로) 여기서 읽는다 */
    preloadedPhase?: OrderFulfillmentPhase,
    /** 일괄 조회가 미리 읽어 온 «살아 있는 셀메이트 업로드 송장이 있는가». 없으면 여기서 읽는다 */
    preloadedHasLiveUpload?: boolean,
  ): Promise<StoreOrderActionsResponseDto> {
    const foRows = await this.loadFoRows(so.id);
    const phaseInput = await this.loadFulfillmentPhaseInput(so.id, foRows);
    // 단계는 관리자 뱃지·일별 통계와 같은 사다리 한 벌에서 온다 — 진행 요약(소포 수)만 여기서 센다
    const phase = preloadedPhase ?? (await this.loadFulfillmentPhase(so.id));
    const fulfillmentStatus = phase.storePhase;
    const printInProduction =
      fulfillmentStatus === 'preparing' &&
      phaseInput.printInProduction === true &&
      !(await this.printOrders.hasActiveNonPrintLine(so.id));
    const progress = shipmentProgressOf(phaseInput);
    const hasLiveUpload = preloadedHasLiveUpload ?? (await this.loadLiveSellmateUploadOrderIds([so.id])).has(so.id);
    const customerFulfillment = await this.customerFulfillmentOf(so, fulfillmentStatus, hasLiveUpload);
    // 출고로 처리했지만 아직 송장이 없는 주문
    const awaitingWaybill = fulfillmentStatus === 'shipping' && customerFulfillment.status === 'preparing';
    const shipmentProgress: ShipmentProgressDto | undefined =
      progress.total > 0 && !awaitingWaybill ? progress : undefined;
    const isChannelOrder = so.salesChannel !== 'medusa';
    // 채널 주문의 정산 상태가 환불 배지를 정한다(#1016 36번 재설계 판정 5) — 정산이 할 말이 없으면 null 이고 아래 도출을 쓴다
    const settlementRefund = so.salesChannel === 'medusa' ? await this.channelSettlementRefundStatus(so) : null;

    const availableActions: StoreOrderAction[] = [];
    let refundStatus: StoreRefundStatus = overrideRefundStatus ?? 'none';
    let claimStatus: StoreClaimStatus = 'none';
    let refundSummary: RefundSummaryDto | undefined;

    // cancellation_linked_wallet_refund 조회: 취소된 주문 + 부분취소(manual_pending) 모두 해당
    const needsRefundLookup =
      (so.status === 'cancelled' && !overrideRefundStatus) || (so.status !== 'cancelled' && so.walletIntentId);

    if (needsRefundLookup) {
      const refundLinks = await this.db.db
        .select({
          id: inventoryTables.businessLinks.id,
          relationName: inventoryTables.businessLinks.relationName,
          metadata: inventoryTables.businessLinks.metadata,
          createdAt: inventoryTables.businessLinks.createdAt,
        })
        .from(inventoryTables.businessLinks)
        .where(
          and(
            eq(inventoryTables.businessLinks.sourceType, 'sales_order'),
            eq(inventoryTables.businessLinks.sourceId, so.id),
            inArray(inventoryTables.businessLinks.relationName, [
              'cancellation_linked_wallet_refund',
              'order_lifecycle_refund_collected',
            ]),
          ),
        )
        .orderBy(desc(inventoryTables.businessLinks.createdAt));

      // 채널 주문의 환불은 채널이 한다 — 수집된 환불(order_lifecycle_refund_collected)이 그 기록이다(#1016 35번 §7.5).
      const walletLinks = refundLinks.filter((r) => r.relationName === 'cancellation_linked_wallet_refund');
      const collected = refundLinks.filter((r) => r.relationName === 'order_lifecycle_refund_collected');
      const collectedAmount = collected.reduce((sum, r) => {
        const amount = (r.metadata as Record<string, unknown>)?.amount;
        return sum + (typeof amount === 'number' ? amount : 0);
      }, 0);
      const latestLink = walletLinks[0];

      if (so.status === 'cancelled' && !overrideRefundStatus) {
        if (latestLink) {
          refundStatus = storeRefundStatusOf((latestLink.metadata as Record<string, unknown>)?.refundStatus);
        } else if (collected.length > 0) {
          refundStatus = 'succeeded';
        } else {
          refundStatus = so.walletIntentId ? 'pending' : 'none';
        }
      }

      // refundSummary 조립: 취소/부분취소 모두 지원
      const summaryLink =
        latestLink ??
        // 아직 cancelled가 아닌 주문에서 manual_pending 부분취소 링크 탐색
        walletLinks.find((r) => {
          const m = r.metadata as Record<string, unknown>;
          return m?.refundStatus === 'manual_pending';
        });

      if (summaryLink) {
        const m = summaryLink.metadata as Record<string, unknown>;
        const summaryStatus =
          m?.refundStatus === REFUND_REQUESTED || m?.refundStatus === REFUND_WAIVED
            ? storeRefundStatusOf(m.refundStatus)
            : typeof m?.refundStatus === 'string' && VALID_REFUND_STATUSES.has(m.refundStatus as StoreRefundStatus)
              ? (m.refundStatus as StoreRefundStatus)
              : refundStatus !== 'none'
                ? refundStatus
                : undefined;

        if (summaryStatus && summaryStatus !== 'none') {
          // 부분취소(manual_pending)는 refundEstimateAmount, 전체취소는 amount
          const summaryAmount =
            typeof m?.refundEstimateAmount === 'number'
              ? m.refundEstimateAmount
              : typeof m?.amount === 'number'
                ? m.amount
                : null;
          refundSummary = buildRefundSummary({
            status: summaryStatus,
            amount: summaryAmount,
            manualRequired: summaryStatus === 'manual_pending',
            lastUpdatedAt: summaryLink.createdAt?.toISOString() ?? null,
          });
        }
      } else if (collected.length > 0) {
        // refundLinks 는 createdAt desc 정렬이라 collected[0] 이 최근이다
        refundSummary = buildRefundSummary({
          status: 'succeeded',
          amount: collectedAmount,
          manualRequired: false,
          lastUpdatedAt: collected[0].createdAt?.toISOString() ?? null,
        });
      } else if (refundStatus !== 'none') {
        // businessLink 없지만 refundStatus가 있는 경우 (walletIntentId 있는 대기 상태)
        refundSummary = buildRefundSummary({
          status: refundStatus,
          amount: null,
          manualRequired: refundStatus === 'manual_pending',
          lastUpdatedAt: null,
        });
      }
    }

    if (settlementRefund) {
      refundStatus = settlementRefund;
      refundSummary = buildRefundSummary({
        status: settlementRefund,
        amount: null,
        manualRequired: false,
        lastUpdatedAt: null,
      });
    }

    const cancelUnavailableReason =
      so.status === 'timeout'
        ? undefined
        : await this.cancelUnavailableReasonOf(so, foRows, phaseInput, phase, hasLiveUpload);

    if (so.status === 'timeout') {
      // 아무 액션 없음
    } else if (cancelUnavailableReason === 'already_shipped') {
      if (!awaitingWaybill) availableActions.push('track');
      availableActions.push('receipt');
      // claimStatus 는 진행 중 반품 예정 기록이 있는지만 말한다(K8 PR 10 N5). 반품 버튼은 그것과 무관하게 청구 가능한
      // 배송완료 소포(claimable > 0)가 있으면 낸다 — Medusa 는 한 주문에 반품 여럿을 받고(K8 PR 3), 진행 중 반품이 잡은
      // 수량은 이미 claimable 에서 빠져 있다(K6 SKU 몫). 교환은 그 소포 중 인쇄 줄이 아닌 것이 있을 때만 낸다(K8 PR11b N4) —
      // 인쇄 상품은 같은 것을 다시 만들어 보낼 수 없다. 기준은 자격 API 의 `exchangeable` 과 같다(`printLineSql`).
      const [activeReturn, claimableParcels, printLines] = await Promise.all([
        this.db.db
          .select({ id: inventoryTables.customerReturns.id })
          .from(inventoryTables.customerReturns)
          .where(
            and(
              eq(inventoryTables.customerReturns.salesOrderId, so.id),
              inArray(inventoryTables.customerReturns.status, [...CUSTOMER_RETURN_ACTIVE_STATUSES]),
            ),
          )
          .limit(1)
          .then((r) => r[0]),
        readParcelClaimEligibility(this.db.db, so.id),
        this.db.db
          .select({ id: inventoryTables.salesOrderLines.id })
          .from(inventoryTables.salesOrderLines)
          .where(and(eq(inventoryTables.salesOrderLines.salesOrderId, so.id), printLineSql())),
      ]);
      if (activeReturn) claimStatus = 'return_requested';
      if (claimableParcels.some((parcel) => parcel.claimable > 0)) availableActions.push('return');
      if (hasExchangeableParcel(claimableParcels, new Set(printLines.map((line) => line.id)))) {
        availableActions.push('exchange');
      }
    } else if (cancelUnavailableReason) {
      availableActions.push('receipt');
    } else {
      availableActions.push('cancel');
      availableActions.push('receipt');
    }

    return {
      orderId: so.id,
      channelOrderId: so.channelOrderId,
      orderStatus: so.status,
      fulfillmentStatus: customerFulfillment.status,
      shippedItems: customerFulfillment.shippedItems,
      printInProduction,
      shipmentProgress,
      refundStatus,
      refundSummary,
      claimStatus,
      availableActions,
      cancelUnavailableReason:
        awaitingWaybill && cancelUnavailableReason === 'already_shipped'
          ? 'already_processing'
          : cancelUnavailableReason,
      // 현재는 결제확인된 주문(authorized/captured)만 수집되므로 walletIntentId가 있으면 항상 paid.
      // 무통장입금 도입 시 Wallet intent status를 확인해 'awaiting_payment'로 분기한다.
      paymentStatus: so.walletIntentId ? 'paid' : undefined,
      channelInfo: isChannelOrder ? { channel: so.salesChannel, ...CHANNEL_CANCEL_URLS[so.salesChannel] } : undefined,
    };
  }

  private async cancelUnavailableReasonOf(
    so: SalesOrderRow,
    foRows: PhaseFoRow[],
    phaseInput: FulfillmentPhaseInput,
    phase: OrderFulfillmentPhase,
    hasLiveUpload: boolean,
  ): Promise<StoreCancelUnavailableReason | undefined> {
    const block = await this.selfCancelBlockOf(so, foRows, phaseInput, phase, hasLiveUpload);

    if (block) return block.reason;

    // 와우프레스가 제작에 들어갔거나 인쇄 취소를 거절했고 인쇄 말고 취소할 상품이 없으면 버튼을 숨긴다. 다른 상품이 있으면 열어 두고
    // 요청이 PRINT_PARTIAL_CANCEL_AVAILABLE 로 인쇄 제외 취소를 묻는다 — 서버는 판정이 아니라 인쇄 취소 단계에서 거절한다
    if (
      (phaseInput.printInProduction || phaseInput.printStatuses?.includes('cancel_refused')) &&
      !(await this.hasNonPrintLine(so.id))
    ) {
      return phaseInput.printInProduction ? 'print_in_production' : 'already_processing';
    }

    return undefined;
  }

  private selfCancelBlockOf(
    so: SalesOrderRow,
    foRows: PhaseFoRow[],
    phaseInput: FulfillmentPhaseInput,
    phase: OrderFulfillmentPhase,
    hasLiveUpload: boolean,
  ): Promise<SelfCancelBlock | null> {
    return selfCancelBlock(
      {
        orderStatus: so.status,
        salesChannel: so.salesChannel,
        // 사다리의 «나간 것» — FO 없이 셀메이트로 나간 주문(SO shipped)도 잡는다(P4). FO·상자만 보면 그 주문의
        // 인쇄 제외 취소가 라인 범위 부분취소로 판매주문 shipped 가드를 지나간다
        anyShipped: phase.anyShipped,
        hasLiveUploadedWaybill: hasLiveUpload,
        hasForwarded: phase.hasForwarded,
        pickingStarted: isPickingStarted(foRows),
        // 상자가 복구 중이면 예약 재계산이 FO 를 recovery_required 로 투영해 loadFulfillmentPhaseInput 이 상자 상태를 읽어 온다
        hasRecoveryBox: phaseInput.activeShipmentStatuses.includes('recovery_required'),
      },
      () => this.hasExercisedDigitalAsset(so.id),
    );
  }

  private async channelSettlementRefundStatus(so: SalesOrderRow): Promise<StoreRefundStatus | null> {
    const facts = await this.cancelRequests.settlementFactsFor(so.id);
    if (facts.length === 0) return null;
    const transfer = needsTransferCheck(facts)
      ? manualTransferOf(
          so.walletIntentId ? await this.walletRefundClient.listRefundsByIntent(so.walletIntentId) : null,
        )
      : null;
    return channelRefundStatus(facts, transfer);
  }

  private async processCancelRequest(
    so: SalesOrderRow,
    customerId: string,
    dto: StoreCancelOrderDto,
    fulfillmentCommandContext?: { idempotencyKey: string; actorId: string; actorRoles: string[] },
  ): Promise<StoreOrderActionsResponseDto> {
    if (fulfillmentCommandContext) {
      const replay = await this.cancelRequests.findBySourceKey(so.id, fulfillmentCommandContext.idempotencyKey);
      if (replay) return this.buildActionsView(await this.findSoOrThrow({ id: so.id }));
    }
    if (so.status === 'timeout') throw new BadRequestException('타임아웃된 주문은 취소할 수 없습니다.');

    const foRows = await this.loadFoRows(so.id);
    const block = await this.selfCancelBlockOf(
      so,
      foRows,
      await this.loadFulfillmentPhaseInput(so.id, foRows),
      await this.loadFulfillmentPhase(so.id),
      (await this.loadLiveSellmateUploadOrderIds([so.id])).has(so.id),
    );

    if (block) throw new BadRequestException(block.message);

    await this.cancellation.request({
      requester: { kind: 'customer', customerId },
      salesOrderId: so.id,
      sourceKey: fulfillmentCommandContext?.idempotencyKey,
      reasonCode: dto.reasonCode,
      reasonDetail: dto.reasonDetail,
      excludePrint: dto.excludePrint,
    });
    // 확정 트랜잭션이 판매주문을 취소했다 — 요청 전에 읽은 so 로 만들면 «취소 요청됨»으로 한 번 더 말한다(PR 4 넘길 것 1)
    return this.buildActionsView(await this.findSoOrThrow({ id: so.id }));
  }

  private async loadFoRows(salesOrderId: string): Promise<PhaseFoRow[]> {
    return this.db.db
      .select({ status: inventoryTables.fulfillmentOrders.status })
      .from(inventoryTables.fulfillmentOrders)
      .where(eq(inventoryTables.fulfillmentOrders.salesOrderId, salesOrderId));
  }

  private async loadFulfillmentPhaseInput(salesOrderId: string, foRows: PhaseFoRow[]): Promise<FulfillmentPhaseInput> {
    const foCount = foRows.length;
    const allFoCanceled = foCount > 0 && foRows.every((fo) => fo.status === 'canceled');
    // 입점사 상자 단계는 FO 상태와 무관하게 늘 읽는다 — 넘김은 출고가 아니라 FO status 가 «나갔다»를 말하지 않는다
    const supplierShipmentStages = foCount > 0 ? await this.loadSupplierShipmentStages(salesOrderId) : [];

    // 상자 상태는 진행 요약·반품 자격·복구 중 상자 판정에만 쓴다(출고 여부는 사다리가 정한다).
    // 확실히 출고된 FO.
    const definitelyShipped = foRows.some(
      (fo) => fo.status === 'shipped' || fo.status === 'partially_shipped' || fo.status === 'completed',
    );
    // recovery_required 는 shippedQty>0 를 가릴 수 있어(progress projector 가 recovery 를 먼저 판정)
    // 반드시 상자를 로드해 이미 배송된 박스를 확인해야 한다.
    const maybeMaskedByRecovery = foRows.some((fo) => fo.status === 'recovery_required');
    const activeShipmentStatuses =
      definitelyShipped || maybeMaskedByRecovery ? await this.loadActiveShipmentStatuses(salesOrderId) : [];

    const base = { foCount, allFoCanceled, activeShipmentStatuses, supplierShipmentStages };
    const prints = (await this.printOrders.forSalesOrder(salesOrderId)).filter(isLivePrint);
    if (prints.length === 0) return base;
    return {
      ...base,
      printStatuses: prints.map((p) => p.status),
      printInProduction: prints.some((p) => p.vendorInProduction),
    };
  }

  /**
   * 고객에게 내는 진행 단계 — 관리자·통계의 사다리 단계는 바꾸지 않고 고객 응답에만 덧씌운다. 취소가 우선이다.
   * - 출고로 처리했는데 송장이 없다 → preparing
   * - 업로드 송장에 담긴 상품이 주문보다 적다 → partially_shipping
   * - 업로드 송장만 있어 배송조회 전체가 unknown 이다 → unknown
   */
  private async customerFulfillmentOf(
    so: SalesOrderRow,
    storePhase: StoreFulfillmentStatus,
    hasLiveUpload: boolean,
  ): Promise<CustomerFulfillment> {
    if (storePhase === 'canceled' || so.status === 'cancelled') return { status: storePhase };

    if (!hasLiveUpload) {
      if (storePhase !== 'shipping' || !mayAwaitWaybill(so)) return { status: storePhase };

      return { status: hasTrackingNumber(await this.buildTrackingView(so)) ? storePhase : 'preparing' };
    }

    const view = await this.buildTrackingView(so);
    const shippedItems = (await this.loadUploadedParcels(so.id, view))?.partial;

    if (shippedItems) return { status: 'partially_shipping', shippedItems };

    return { status: view.status === 'unknown' ? 'unknown' : storePhase };
  }

  // 임시: WMS 출고가 시작되면 지운다. 업로드 송장에 담긴 상품과, 일부만 보냈으면 상품별 보낸 수량
  private async loadUploadedParcels(
    salesOrderId: string,
    view: Pick<StoreOrderTrackingResponseDto, 'shipments'>,
  ): Promise<{ itemsByWaybill: Map<string, StoreParcelItemDto[]>; partial: ShippedOrderItem[] | null } | null> {
    const waybillIds = view.shipments.flatMap((s) => (s.source === 'sellmate_upload' ? [s.legId] : []));
    if (waybillIds.length === 0) return null;

    const I = inventoryTables.sellmateWaybillItems;
    const L = inventoryTables.salesOrderLines;
    const items = await this.db.db
      .select({
        waybillId: I.waybillId,
        salesOrderLineId: I.salesOrderLineId,
        quantity: I.quantity,
        productName: L.productName,
      })
      .from(I)
      .innerJoin(L, eq(L.id, I.salesOrderLineId))
      .where(inArray(I.waybillId, waybillIds));
    if (items.length === 0) return null;

    const itemsByWaybill = new Map<string, StoreParcelItemDto[]>();

    for (const item of items) {
      const parcel = itemsByWaybill.get(item.waybillId) ?? [];
      parcel.push({ productName: item.productName, quantity: item.quantity });
      itemsByWaybill.set(item.waybillId, parcel);
    }

    // 다른 경로로 나간 상자가 섞이면 남은 상품을 단정하지 않는다. 인쇄물은 따로 나가므로 비교에서 뺀다
    const onlyUploads = view.shipments.every(
      (s) => s.source === 'sellmate_upload' || s.source === 'print' || !s.trackingNumber,
    );
    if (!onlyUploads) return { itemsByWaybill, partial: null };

    const lines = await this.db.db
      .select({ id: L.id, channelOrderItemId: L.channelOrderItemId, remaining: lineRemainingSql(L.quantity, L.id) })
      .from(L)
      .where(
        and(
          eq(L.salesOrderId, salesOrderId),
          sql`NOT ${printLineSql()}`,
          sql`${L.requiresShipping} IS DISTINCT FROM false`,
          sql`${L.fulfillmentKind} IS DISTINCT FROM 'digital'`,
        ),
      );
    const partial = partialShipmentOf(
      lines.flatMap(({ channelOrderItemId, ...line }) => (channelOrderItemId ? [{ ...line, channelOrderItemId }] : [])),
      waybillIds.map((id) => ({ items: items.filter((item) => item.waybillId === id) })),
    );

    return { itemsByWaybill, partial };
  }

  // 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
  private async loadLiveSellmateUploadOrderIds(salesOrderIds: string[]): Promise<Set<string>> {
    if (salesOrderIds.length === 0) return new Set();
    const rows = await this.db.db
      .select({ salesOrderId: inventoryTables.sellmateWaybills.salesOrderId })
      .from(inventoryTables.sellmateWaybills)
      .where(
        and(
          inArray(inventoryTables.sellmateWaybills.salesOrderId, salesOrderIds),
          isNull(inventoryTables.sellmateWaybills.voidedAt),
        ),
      );
    return new Set(rows.map((row) => row.salesOrderId));
  }

  /** 사다리 한 벌이 낸 이 주문의 단계. 방금 읽은 주문이라 맵에 없으면 프로그램 결함이다 — 기본값으로 덮지 않는다 */
  private async loadFulfillmentPhase(salesOrderId: string): Promise<OrderFulfillmentPhase> {
    const phase = (await readOrderFulfillmentPhases(this.db.db, [salesOrderId])).get(salesOrderId);
    if (!phase) throw new Error(`Fulfillment phase missing for sales order ${salesOrderId}`);
    return phase;
  }

  /** 창고 상자만 — 입점사 상자는 `loadSupplierShipmentStages` 가 단계로 센다. 둘 다 읽으면 입점사 상자가 두 번 세진다 */
  private async loadActiveShipmentStatuses(salesOrderId: string): Promise<string[]> {
    const rows = await this.db.db.execute(sql`
      SELECT DISTINCT s.id, s.status
        FROM shipments s
        JOIN shipment_lines sl ON sl.shipment_id = s.id
        JOIN fulfillment_order_items foi ON foi.id = sl.fulfillment_order_item_id
        JOIN fulfillment_orders fo ON fo.id = foi.fulfillment_order_id
       WHERE fo.sales_order_id = ${salesOrderId}
         AND s.warehouse_id IS NOT NULL
         AND s.status NOT IN ('canceled', 'superseded')
    `);
    return Array.from(rows as unknown as ArrayLike<{ status: string }>).map((r) => r.status);
  }

  /** 이 주문의 입점사 상자 단계(K3 PR4) — 단계 정의는 `supplier-shipment-stage.ts` 하나다 */
  private async loadSupplierShipmentStages(salesOrderId: string): Promise<SupplierShipmentStage[]> {
    const rows = await this.db.db.execute<{
      id: string;
      status: ShipmentStatus;
      supplier_handoff_id: string | null;
    }>(sql`
      SELECT DISTINCT s.id, s.status, s.supplier_handoff_id
        FROM shipments s
        JOIN shipment_lines sl ON sl.shipment_id = s.id
        JOIN fulfillment_order_items foi ON foi.id = sl.fulfillment_order_item_id
        JOIN fulfillment_orders fo ON fo.id = foi.fulfillment_order_id
       WHERE fo.sales_order_id = ${salesOrderId}
         AND s.supplier_id IS NOT NULL
         AND s.status NOT IN ('canceled', 'superseded')
    `);
    return Array.from(rows).flatMap((r) => {
      const stage = supplierShipmentStage({ id: r.id, status: r.status, supplierHandoffId: r.supplier_handoff_id });
      return stage ? [stage] : [];
    });
  }

  // ── Return progress ───────────────────────────────────────────────────────

  /** 고객 반품 상세의 회수·창고 진행. 반품은 Medusa 반품 ID(channel_return_id)로 찾고, 남의 주문이면 404 다. */
  async getReturnProgressByChannelOrder(
    channelOrderId: string,
    channelReturnId: string,
    customerId: string,
  ): Promise<StoreReturnProgressResponseDto> {
    // 남의 주문도 없는 주문과 같은 404 — 반품이 있는지 흘리지 않는다
    const so = await this.findSoOrThrow({ channelOrderId, salesChannel: 'medusa' });
    if (so.customerId !== customerId) throw new NotFoundException('반품을 찾을 수 없습니다.');
    const cr = inventoryTables.customerReturns;
    const record = await this.db.db
      .select({ id: cr.id, arrivedAt: cr.arrivedAt, inspectedAt: cr.inspectedAt, settledAt: cr.settledAt })
      .from(cr)
      .where(and(eq(cr.salesOrderId, so.id), eq(cr.channelReturnId, channelReturnId)))
      .limit(1)
      .then((r) => r[0]);
    if (!record) throw new NotFoundException('반품을 찾을 수 없습니다.');

    // 다시 접수하면 새 행이 생긴다 — 가장 최근 행이 지금 회수다
    const p = inventoryTables.customerReturnPickups;
    const pickup = await this.db.db
      .select({
        carrier: p.carrier,
        waybillNo: p.waybillNo,
        status: p.status,
        pickedUpAt: p.pickedUpAt,
      })
      .from(p)
      .where(eq(p.customerReturnId, record.id))
      .orderBy(desc(p.createdAt))
      .limit(1)
      .then((r) => r[0]);

    return {
      carrier: pickup?.carrier ?? null,
      carrierName: pickup ? (CARRIER_NAMES[pickup.carrier] ?? pickup.carrier) : null,
      waybillNo: pickup?.waybillNo ?? null,
      pickupStatus: pickupStatusOf(pickup),
      pickedUpAt: pickup?.pickedUpAt ?? null,
      arrivedAt: record.arrivedAt,
      inspectedAt: record.inspectedAt,
      settledAt: record.settledAt,
    };
  }

  // ── Tracking ──────────────────────────────────────────────────────────────

  async getTrackingByChannelOrder(channelOrderId: string, customerId: string): Promise<StoreOrderTrackingResponseDto> {
    const so = await this.findSoOrThrow({ channelOrderId, salesChannel: 'medusa' }, customerId);
    return this.customerTrackingView(so);
  }

  async getTracking(orderId: string, customerId: string): Promise<StoreOrderTrackingResponseDto> {
    const so = await this.findSoOrThrow({ id: orderId }, customerId);
    return this.customerTrackingView(so);
  }

  private async customerTrackingView(so: SalesOrderRow): Promise<StoreOrderTrackingResponseDto> {
    const view = await this.buildTrackingView(so);

    if (view.status === 'shipping' && mayAwaitWaybill(so) && !hasTrackingNumber(view)) {
      return { ...view, status: 'preparing', shipments: [] };
    }

    const uploaded = await this.loadUploadedParcels(so.id, view);
    if (!uploaded) return view;

    return {
      ...view,
      shipments: view.shipments.map((s) => ({ ...s, parcelItems: uploaded.itemsByWaybill.get(s.legId) })),
      hasUnshippedItems: uploaded.partial !== null,
    };
  }

  private async buildTrackingView(so: SalesOrderRow): Promise<StoreOrderTrackingResponseDto> {
    const fos = await this.db.db
      .select()
      .from(inventoryTables.fulfillmentOrders)
      .where(eq(inventoryTables.fulfillmentOrders.salesOrderId, so.id));

    const foIds = fos.map((fo) => fo.id);

    const printRows = await this.printOrders.forSalesOrder(so.id);
    const printShipments = buildPrintShipments(printRows);
    const untrackedPrints = printRows.filter((p) => !p.trackingNumber && isLivePrint(p)).length;

    // 출고주문이 없으면 배송 정보 없음
    if (foIds.length === 0) {
      const shipments = [...printShipments, ...(await this.sellmateShipments(so.id, printShipments))];

      return {
        orderId: so.id,
        channelOrderId: so.channelOrderId,
        status: shipments.length > 0 ? deriveOverallTrackingStatus(shipments, untrackedPrints) : 'not_shipped',
        shipments,
      };
    }

    const fulfillmentOrderItems = await this.db.db
      .select()
      .from(inventoryTables.fulfillmentOrderItems)
      .where(
        and(
          inArray(inventoryTables.fulfillmentOrderItems.fulfillmentOrderId, foIds),
          eq(inventoryTables.fulfillmentOrderItems.salesOrderId, so.id),
        ),
      );

    const fulfillmentOrderItemIds = fulfillmentOrderItems.map((item) => item.id);
    const shipmentLineRows =
      fulfillmentOrderItemIds.length > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.shipmentLines)
            .where(inArray(inventoryTables.shipmentLines.fulfillmentOrderItemId, fulfillmentOrderItemIds))
        : [];

    const shipmentDtos =
      shipmentLineRows.length > 0
        ? await this.buildV2TrackingShipments(fulfillmentOrderItems, shipmentLineRows)
        : await this.buildLegacyTrackingShipments(fos);

    const knownShipments = [...shipmentDtos, ...printShipments];
    const allShipments = [...knownShipments, ...(await this.sellmateShipments(so.id, knownShipments))];
    const overallStatus = deriveOverallTrackingStatus(allShipments, untrackedPrints);

    return {
      orderId: so.id,
      channelOrderId: so.channelOrderId,
      status: overallStatus,
      shipments: allShipments,
    };
  }

  // 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드). 셀메이트로 나간 주문에 CS 가 올린 송장을 덧붙인다
  private async sellmateShipments(salesOrderId: string, known: StoreShipmentDto[]): Promise<StoreShipmentDto[]> {
    const rows = await this.db.db
      .select({
        id: inventoryTables.sellmateWaybills.id,
        carrier: inventoryTables.sellmateWaybills.carrier,
        trackingNo: inventoryTables.sellmateWaybills.trackingNo,
      })
      .from(inventoryTables.sellmateWaybills)
      // 무효가 된 번호는 현재 배송이 아니다 — 정정 이력에만 남는다
      .where(
        and(
          eq(inventoryTables.sellmateWaybills.salesOrderId, salesOrderId),
          isNull(inventoryTables.sellmateWaybills.voidedAt),
        ),
      )
      .orderBy(inventoryTables.sellmateWaybills.createdAt);
    const digits = (no: string) => no.replace(/[\s-]/g, '');
    const knownNos = new Set(known.map((shipment) => digits(shipment.trackingNumber)));

    return buildSellmateShipments(rows.filter((row) => !knownNos.has(digits(row.trackingNo))));
  }

  private async buildV2TrackingShipments(
    fulfillmentOrderItems: Array<typeof inventoryTables.fulfillmentOrderItems.$inferSelect>,
    shipmentLineRows: Array<typeof inventoryTables.shipmentLines.$inferSelect>,
  ): Promise<StoreShipmentDto[]> {
    const shipmentIds = [...new Set(shipmentLineRows.map((line) => line.shipmentId))];
    // 합포장으로 합쳐진 원래 상자(superseded)는 라인이 남아 있어도 고객에게 보이지 않는다 — 합친 상자가 그 소포다(F11)
    const shipmentRows = await this.db.db
      .select()
      .from(inventoryTables.shipments)
      .where(
        and(
          inArray(inventoryTables.shipments.id, shipmentIds),
          notInArray(inventoryTables.shipments.status, ['canceled', 'superseded']),
        ),
      );
    const visibleShipmentIds = new Set(shipmentRows.map((shipment) => shipment.id));

    const dispatchAttempts = await this.db.db
      .select()
      .from(inventoryTables.dispatchAttempts)
      .where(inArray(inventoryTables.dispatchAttempts.shipmentId, [...visibleShipmentIds]));
    // waybills 는 shipmentId 로 키잉된다(invoice 처럼 issuedForFulfillmentOrderId 없음). 상태 무필터로
    // 전량 로드해 attempt 별 자기 운송장(회수된 voided 포함)까지 이력을 보존한다 — 활성 필터는 fallback 에서만.
    const waybillRows =
      visibleShipmentIds.size > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.waybills)
            .where(inArray(inventoryTables.waybills.shipmentId, [...visibleShipmentIds]))
            .orderBy(desc(inventoryTables.waybills.createdAt))
        : [];
    const trackingRows =
      visibleShipmentIds.size > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.shipmentTracking)
            .where(inArray(inventoryTables.shipmentTracking.shipmentId, [...visibleShipmentIds]))
        : [];

    const salesOrderLineIds = [
      ...new Set(fulfillmentOrderItems.flatMap((item) => (item.salesOrderLineId ? [item.salesOrderLineId] : []))),
    ];
    const salesOrderLines =
      salesOrderLineIds.length > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.salesOrderLines)
            .where(inArray(inventoryTables.salesOrderLines.id, salesOrderLineIds))
        : [];

    const fulfillmentOrderItemById = new Map(fulfillmentOrderItems.map((item) => [item.id, item]));
    const salesOrderLineById = new Map(salesOrderLines.map((line) => [line.id, line]));
    const waybillById = new Map(waybillRows.map((waybill) => [waybill.id, waybill]));
    const trackingByAttempt = new Map<string, typeof trackingRows>();
    const legacyTrackingByShipment = new Map<string, typeof trackingRows>();
    for (const tracking of trackingRows) {
      if (!tracking.dispatchAttemptId) {
        const rows = legacyTrackingByShipment.get(tracking.shipmentId) ?? [];
        rows.push(tracking);
        legacyTrackingByShipment.set(tracking.shipmentId, rows);
        continue;
      }
      const rows = trackingByAttempt.get(tracking.dispatchAttemptId) ?? [];
      rows.push(tracking);
      trackingByAttempt.set(tracking.dispatchAttemptId, rows);
    }

    return shipmentRows
      .map((shipment): StoreShipmentDto | null => {
        const lines = shipmentLineRows
          .filter((line) => line.shipmentId === shipment.id)
          .flatMap((line) => {
            const item = fulfillmentOrderItemById.get(line.fulfillmentOrderItemId);
            if (!item?.salesOrderLineId) return [];
            return [
              {
                shipmentLineId: line.id,
                fulfillmentOrderItemId: item.id,
                salesOrderLineId: item.salesOrderLineId,
                channelOrderItemId: salesOrderLineById.get(item.salesOrderLineId)?.channelOrderItemId ?? null,
                skuId: line.skuId,
                quantity: line.qty,
              },
            ];
          });
        if (lines.length === 0) return null;

        const attemptDtos = dispatchAttempts
          .filter((attempt) => attempt.shipmentId === shipment.id)
          .sort((a, b) => a.attemptNo - b.attemptNo)
          .map((attempt) => {
            const waybill = attempt.waybillId ? waybillById.get(attempt.waybillId) : undefined;
            const carrier = normalizeCarrierCode(waybill?.carrier ?? null);
            const trackingNumber = waybill?.trackingNo ?? '';
            const events = (trackingByAttempt.get(attempt.id) ?? [])
              .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
              .map((event) => ({
                status: event.status,
                location: event.location ?? null,
                timestamp: event.timestamp,
              }));
            return {
              dispatchAttemptId: attempt.id,
              attemptNo: attempt.attemptNo,
              status: deriveAttemptTrackingStatus(attempt.status, events),
              recalled: attempt.status === 'recalled',
              waybillId: waybill?.id ?? null,
              carrier,
              carrierName: CARRIER_NAMES[carrier] ?? carrier,
              trackingNumber,
              trackingUrl: trackingNumber ? buildTrackingUrl(carrier, trackingNumber) : null,
              dispatchedAt: attempt.dispatchedAt,
              carrierAcceptedAt: attempt.carrierAcceptedAt,
              recalledAt: attempt.recalledAt,
              trackingEvents: events,
            };
          });
        const currentAttempt = [...attemptDtos].reverse().find((attempt) => !attempt.recalled);
        const fulfillmentOrderIds = [
          ...new Set(
            shipmentLineRows
              .filter((line) => line.shipmentId === shipment.id)
              .flatMap((line) => {
                const item = fulfillmentOrderItemById.get(line.fulfillmentOrderItemId);
                return item ? [item.fulfillmentOrderId] : [];
              }),
          ),
        ];
        const deliveredEvent = [...(currentAttempt?.trackingEvents ?? [])]
          .reverse()
          .find((event) => event.status === 'delivered');
        const legacyWaybill =
          attemptDtos.length === 0
            ? waybillRows.find((waybill) => waybill.shipmentId === shipment.id && isActiveWaybillStatus(waybill.status))
            : undefined;
        const legacyCarrier = normalizeCarrierCode(legacyWaybill?.carrier ?? null);
        const legacyTrackingEvents =
          attemptDtos.length === 0
            ? (legacyTrackingByShipment.get(shipment.id) ?? [])
                .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
                .map((event) => ({
                  status: event.status,
                  location: event.location ?? null,
                  timestamp: event.timestamp,
                }))
            : [];

        return {
          legId: shipment.id,
          source: 'wms' as const,
          shipmentId: shipment.id,
          fulfillmentOrderId: fulfillmentOrderIds[0],
          fulfillmentOrderIds,
          carrier: currentAttempt?.carrier ?? legacyCarrier,
          carrierName: currentAttempt?.carrierName ?? CARRIER_NAMES[legacyCarrier] ?? legacyCarrier,
          trackingNumber: currentAttempt?.trackingNumber ?? legacyWaybill?.trackingNo ?? '',
          trackingUrl:
            currentAttempt?.trackingUrl ??
            (legacyWaybill?.trackingNo ? buildTrackingUrl(legacyCarrier, legacyWaybill.trackingNo) : null),
          status: currentAttempt?.status ?? (attemptDtos.length === 0 ? shipment.status : 'preparing'),
          shippedAt: currentAttempt?.dispatchedAt ?? (attemptDtos.length === 0 ? shipment.shippedAt : null),
          deliveredAt: deliveredEvent?.timestamp ?? (attemptDtos.length === 0 ? (shipment.deliveredAt ?? null) : null),
          eta: null,
          trackingEvents: currentAttempt?.trackingEvents ?? legacyTrackingEvents,
          lines,
          dispatchAttempts: attemptDtos,
        };
      })
      .filter((shipment): shipment is StoreShipmentDto => shipment !== null)
      .sort((a, b) => (a.shipmentId ?? '').localeCompare(b.shipmentId ?? ''));
  }

  private async buildLegacyTrackingShipments(
    fos: Array<typeof inventoryTables.fulfillmentOrders.$inferSelect>,
  ): Promise<StoreShipmentDto[]> {
    const foIds = fos.map((fo) => fo.id);
    const shipmentRows = await this.db.db
      .select()
      .from(inventoryTables.shipments)
      .where(
        and(
          inArray(inventoryTables.shipments.openedForFulfillmentOrderId, foIds),
          ne(inventoryTables.shipments.status, 'canceled'),
        ),
      );
    // waybills 는 shipmentId 키 — 이미 openedForFulfillmentOrderId 로 조회한 shipmentRows 의 id 로 활성 운송장을 읽는다.
    // (invoice 의 issuedForFulfillmentOrderId 키 조회를 대체. waybill 은 shipment 없이 존재할 수 없으므로 shipment-less DTO 는 없다.)
    const shipmentIds = shipmentRows.map((shipment) => shipment.id);
    const waybillRows =
      shipmentIds.length > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.waybills)
            .where(
              and(
                inArray(inventoryTables.waybills.shipmentId, shipmentIds),
                notInArray(inventoryTables.waybills.status, [...WAYBILL_TERMINAL_STATUSES]),
              ),
            )
            .orderBy(desc(inventoryTables.waybills.createdAt))
        : [];
    const trackingRows =
      shipmentRows.length > 0
        ? await this.db.db
            .select()
            .from(inventoryTables.shipmentTracking)
            .where(inArray(inventoryTables.shipmentTracking.shipmentId, shipmentIds))
        : [];
    // shipment 당 활성 운송장은 uq_waybills_shipment_active 로 1개. createdAt desc 첫 행을 취한다.
    const waybillByShipment = new Map<string, (typeof waybillRows)[number]>();
    for (const waybill of waybillRows) {
      if (!waybillByShipment.has(waybill.shipmentId)) {
        waybillByShipment.set(waybill.shipmentId, waybill);
      }
    }

    return shipmentRows.flatMap((shipment) => {
      if (!shipment.openedForFulfillmentOrderId) return [];
      const waybill = waybillByShipment.get(shipment.id);
      const carrier = normalizeCarrierCode(waybill?.carrier ?? null);
      const trackingNumber = waybill?.trackingNo ?? '';
      const trackingEvents = trackingRows
        .filter((event) => event.shipmentId === shipment.id)
        .sort((a, b) => a.timestamp.getTime() - b.timestamp.getTime())
        .map((event) => ({ status: event.status, location: event.location ?? null, timestamp: event.timestamp }));
      return [
        {
          legId: shipment.id,
          source: 'legacy' as const,
          shipmentId: shipment.id,
          fulfillmentOrderId: shipment.openedForFulfillmentOrderId,
          fulfillmentOrderIds: [shipment.openedForFulfillmentOrderId],
          carrier,
          carrierName: CARRIER_NAMES[carrier] ?? carrier,
          trackingNumber,
          trackingUrl: trackingNumber ? buildTrackingUrl(carrier, trackingNumber) : null,
          status: shipment.status,
          shippedAt: shipment.shippedAt,
          deliveredAt: shipment.deliveredAt,
          eta: null,
          trackingEvents,
          lines: [],
          dispatchAttempts: [],
        },
      ];
    });
  }
}

// ── Module-level helpers ───────────────────────────────────────────────────

function mayAwaitWaybill(so: Pick<SalesOrderRow, 'status' | 'salesChannel' | 'createdAt'>): boolean {
  return so.status === 'shipped' && so.salesChannel === 'medusa' && so.createdAt >= WAYBILL_UPLOAD_STARTED_AT;
}

function hasTrackingNumber(view: Pick<StoreOrderTrackingResponseDto, 'shipments'>): boolean {
  return view.shipments.some((shipment) => shipment.trackingNumber !== '');
}

/**
 * 고객 안내용 환불 summary를 조립한다.
 * 내부 에러/provider 정보는 포함하지 않는다.
 */
function buildRefundSummary(data: {
  status: StoreRefundStatus;
  amount: number | null;
  manualRequired: boolean;
  lastUpdatedAt: string | null;
}): RefundSummaryDto {
  const messages: Record<StoreRefundStatus, string | null> = {
    none: null,
    pending: '환불 처리 중입니다. 결제 수단에 따라 영업일 기준 1~5일 소요될 수 있습니다.',
    manual_pending: '환불 처리에 추가 확인이 필요합니다. 빠른 시일 내에 처리해 드리겠습니다.',
    succeeded: null,
    failed: '환불 처리 중 오류가 발생했습니다. 고객센터로 문의해 주세요.',
    // 문구 정본은 스토어프론트 i18n — 한국어 한 문장이 세 언어 안내를 덮지 않게(PR 4 넘길 것 4)
    delayed: null,
    transfer_pending: null,
  };

  return {
    status: data.status,
    amount: data.amount,
    currency: 'KRW',
    paymentMethodLabel: null, // Wallet provider 정보가 이벤트에 포함될 때 보강 예정
    manualRequired: data.manualRequired,
    expectedProcessingMessage: messages[data.status] ?? null,
    lastUpdatedAt: data.lastUpdatedAt,
  };
}

function computeLineHash(lines: Array<{ salesOrderLineId: string; quantity: number }>): string {
  const sorted = [...lines]
    .sort((a, b) => a.salesOrderLineId.localeCompare(b.salesOrderLineId))
    .map((l) => `${l.salesOrderLineId}:${l.quantity}`)
    .join(',');
  return createHash('sha256').update(sorted).digest('hex').slice(0, 12);
}

// waybill 종료(슬롯 해제) 상태를 제외한 활성 여부. inventory.schema uq_waybills_shipment_active WHERE 와 동치.
function isActiveWaybillStatus(status: string): boolean {
  return !(WAYBILL_TERMINAL_STATUSES as readonly string[]).includes(status);
}

const CARRIER_NAMES: Record<string, string> = CARRIER_NAME_BY_CODE;

function normalizeCarrierCode(raw: string | null | undefined): string {
  if (!raw || raw.trim() === '') return 'UNKNOWN';
  const trimmed = raw.trim();
  if (CARRIER_NAMES[trimmed]) return trimmed;
  const upper = trimmed.toUpperCase();
  if (CARRIER_NAMES[upper]) return upper;
  return CARRIER_CODE_ALIASES[trimmed] ?? CARRIER_CODE_ALIASES[upper] ?? trimmed;
}

export function buildTrackingUrl(carrier: string, trackingNo: string): string | null {
  switch (carrier) {
    case 'CJ':
      return `https://www.cjlogistics.com/ko/tool/parcel/tracking?gnbInvcNo=${trackingNo}`;
    case 'HANJIN':
      return `https://www.hanjin.co.kr/kor/CMS/DeliveryMgr/WaybillResult.do?mCode=MN038&wblnumText2=${trackingNo}`;
    case 'LOTTE':
      return `https://www.lotteglogis.com/mobile/reservation/tracking/linkView?InvNo=${trackingNo}`;
    case 'LOGEN':
      return `https://www.ilogen.com/m/personal/trace/${trackingNo}`;
    case 'KDEXP':
      return `https://kdexp.com/service/delivery/popup/deliveryinfo.do?barcode=${trackingNo}`;
    case 'CJGLS':
      return `https://www.cjlogistics.com/ko/tool/parcel/tracking?gnbInvcNo=${trackingNo}`;
    default:
      return null;
  }
}

function deriveAttemptTrackingStatus(attemptStatus: string, events: Array<{ status: string }>): string {
  if (attemptStatus === 'recalled') return 'recalled';
  if (attemptStatus === 'recovery_required') return 'recovery_required';
  if (events.some((event) => event.status === 'delivered')) return 'delivered';
  if (events.some((event) => event.status === 'in_transit')) return 'in_transit';
  if (events.some((event) => event.status === 'shipped')) return 'shipped';
  if (attemptStatus === 'dispatched') return 'shipped';
  return 'pending';
}

export function deriveOverallTrackingStatus(
  shipments: StoreShipmentDto[],
  untrackedPrints = 0,
): StoreOrderTrackingStatus {
  if (shipments.length === 0) return 'preparing';
  // 상태를 모르는 송장(택배사 사건 없는 셀메이트 업로드)이 남아 있으면 배송 완료로 단정하지 않는다
  const unknown = shipments.some((s) => s.status === 'unknown');
  if (!unknown && untrackedPrints === 0 && shipments.every((s) => s.status === 'delivered')) return 'delivered';
  if (shipments.some((s) => ['shipped', 'in_transit', 'shipping'].includes(s.status))) return 'shipping';
  if (unknown) return 'unknown';
  if (shipments.some((s) => s.status === 'delivered')) return 'shipping';
  return 'preparing';
}

// 인쇄 외주 주문은 송장이 잡힌 것만 배송조회에 올린다 (외주사가 고객에게 직배송)
function buildPrintShipments(rows: PrintOrderRow[]): StoreShipmentDto[] {
  const byTracking = new Map<string, PrintOrderRow[]>();
  for (const row of rows) {
    if (!row.trackingNumber) continue;
    byTracking.set(row.trackingNumber, [...(byTracking.get(row.trackingNumber) ?? []), row]);
  }

  return [...byTracking.entries()].map(([trackingNumber, group]) => {
    const first = group[0];
    const carrier = first.carrier ?? '';

    const allDelivered = group.every((row) => row.status === 'delivered');
    const shippedTimes = group.flatMap((row) => (row.shippedAt ? [row.shippedAt.getTime()] : []));
    const deliveredTimes = group.flatMap((row) => (row.deliveredAt ? [row.deliveredAt.getTime()] : []));

    return {
      legId: `print:${first.id}`,
      source: 'print' as const,
      shipmentId: null,
      fulfillmentOrderId: first.id,
      fulfillmentOrderIds: group.map((row) => row.id),
      carrier,
      carrierName: CARRIER_NAMES[carrier] ?? carrier,
      trackingNumber,
      trackingUrl: buildTrackingUrl(carrier, trackingNumber),
      status: allDelivered ? 'delivered' : 'shipping',
      shippedAt: shippedTimes.length > 0 ? new Date(Math.min(...shippedTimes)) : null,
      deliveredAt: allDelivered && deliveredTimes.length > 0 ? new Date(Math.max(...deliveredTimes)) : null,
      eta: null,
      trackingEvents: [],
      lines: [],
      dispatchAttempts: [],
    };
  });
}

// 임시: WMS 출고가 시작되면 지운다(셀메이트 송장 업로드)
// 셀메이트가 보낸 송장은 택배사 사건이 들어오기 전까지 배송 상태를 모른다 — 올린 시각을 출고 시각으로, 판매주문 상태를
// 이 송장의 배송 상태로 옮기지 않는다. 출고주문이 아니므로 fulfillmentOrderId 는 옛 소비자의 목록 key 로만 남긴다
export function buildSellmateShipments(
  rows: Array<{ id: string; carrier: string; trackingNo: string }>,
): StoreShipmentDto[] {
  return rows.map((row) => ({
    legId: row.id,
    source: 'sellmate_upload' as const,
    shipmentId: null,
    fulfillmentOrderId: row.id,
    fulfillmentOrderIds: [row.id],
    carrier: row.carrier,
    carrierName: CARRIER_NAMES[row.carrier] ?? row.carrier,
    trackingNumber: row.trackingNo,
    trackingUrl: buildTrackingUrl(row.carrier, row.trackingNo),
    status: 'unknown',
    shippedAt: null,
    deliveredAt: null,
    eta: null,
    trackingEvents: [],
    lines: [],
    dispatchAttempts: [],
  }));
}

/** 회수 행 상태를 고객이 읽을 네 갈래로 접는다. 접수 실패(failed)·무효(void)는 다시 접수할 일이라 아직 없는 것으로 본다. */
function pickupStatusOf(
  pickup: { status: string; pickedUpAt: Date | null } | undefined,
): StoreReturnProgressResponseDto['pickupStatus'] {
  if (!pickup) return 'none';
  if (pickup.pickedUpAt) return 'picked_up';
  if (pickup.status === 'reserved' || pickup.status === 'cancel_pending') return 'requested';
  if (pickup.status === 'cancelled') return 'cancelled';
  return 'none';
}
