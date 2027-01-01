import { Injectable } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import type { Permission } from '@app/authorization';
import { DbTx, wmsTables } from '../../inventory/schema/inventory.schema';
import { REQUEST_CHANNEL_CODES } from '../../fulfillment/shipment/shipment-operation-reasons';
import { PrintInProductionError, PrintShippedError } from '../../print-order/services/print-order-cancellation.manager';
import { calculatePartialCancellationRefund } from '../../sales-order/cancellation-refund/partial-cancellation-refund-calculator';
import { cancelScope } from '../../sales-order/channel-cancel-request/channel-cancel-request.manager';
import { ChannelCancelRequestReader } from '../../sales-order/channel-cancel-request/channel-cancel-request.reader';
import {
  readCancelRequestLines,
  readCancelRequestMetadata,
  type CancelRequestLine,
} from '../../sales-order/channel-cancel-request/channel-cancel-request.types';
import { errorDetail, isBadRequestRefusal } from '../../sales-order/channel-order-change/channel-change-blockers';
import {
  cancellationCapabilityOf,
  sellerCenterMessage,
} from '../../sales-order/order-cancellation/channel-cancellation-capability';
import { OrderCancellation } from '../../sales-order/order-cancellation/order-cancellation';
import type { CancellationPlan } from '../../sales-order/services/sales-orders.service';
import { OrderEditRefusedError, OrderEditReplayMismatchError } from '../order-edit.errors';
import { orderEditNote } from '../order-edit.manager';
import { CancelFacts, OrderEditTargetReader } from '../order-edit-target.reader';
import type {
  ApplyContext,
  DelegatedOrderEditHandler,
  DelegatedSettled,
  HandlerPreview,
  OrderEditInputOf,
  OrderEditRefusal,
} from '../order-edit.types';
import {
  SellmateShippedError,
  sellmateShippedRefusal,
  uploadedWaybillsOf,
} from '../../sales-order/sellmate-waybill/sellmate-shipped-lines';
import { cancelEffects } from './cancel-effects';

type CancelEdit = OrderEditInputOf<'cancel'>;

/** 수기 주문(core 정산)에서 작업이 걸린 상자를 취소하는 사람 권한 — `cancelOutstanding` 의 대기·손질 갈래 판정 */
const REOPEN: Permission = 'fulfillment.shipment.reopen';

/** 커널이 사유 글(`reasonDetail`)을 상자 작업 기록 `shipment_operations.reason`(varchar(500))에 그대로 쓴다 */
const REASON_DETAIL_MAX = 500;

type AmendmentRow = typeof wmsTables.salesOrderAmendments.$inferSelect;

/** 채널의 취소 경로(`cancellationCapabilityOf(채널).cancel`) */
type ChannelRoute = 'command' | 'seller_center' | 'core';

/**
 * 이 편집이 가는 취소 경로 — 커널(`OrderCancellation.request` 의 `isMoneyFree`)과 같은 판정. 관문 편집은 늘 운영자 요청이라 줄만 본다:
 * 고른 줄이 하나 이상이고 모두 이 주문에서 core 가 더한 0원 줄이면 'free'(채널과 상관없이 core 가 돈 없이 취소), 아니면 채널의 경로
 */
type CancelRoute = ChannelRoute | 'free';

/** 줄마다 수량을 합친 표 — 같은 줄이 두 번 오면 더한다(커널의 정규화와 같게) */
function quantityByLine(lines: { salesOrderLineId: string; quantity: number }[]): Map<string, number> {
  const byLine = new Map<string, number>();
  for (const line of lines) byLine.set(line.salesOrderLineId, (byLine.get(line.salesOrderLineId) ?? 0) + line.quantity);
  return byLine;
}

/**
 * 자사몰 커널이 그 키로 남긴 요청 행이 이 편집의 본문과 같은가 — 자사몰 커널은 같은 키의 요청 행을 대조 없이 돌려주므로(재전송) 관문이
 * 본다. 줄: 편집에 줄이 있으면 줄마다 수량이 행의 `cancel_line` 과 같아야 하고, 없으면(주문 전체) 행이 전체 취소(또는 31번 전환)여야 한다.
 * 이미 돌려준 금액: 편집 값과 행 명령의 값이 같아야 한다(둘 다 없음도 같음)
 */
function sameCommandRequest(row: AmendmentRow, edit: CancelEdit): boolean {
  const meta = readCancelRequestMetadata(row.metadata);
  if (edit.alreadyRefundedAmount !== meta.request.command.alreadyRefundedAmount) return false;
  if (!edit.lines) return meta.request.scope === 'full' || meta.request.convertedFromFull === true;
  const wanted = quantityByLine(edit.lines);
  const recorded = quantityByLine(readCancelRequestLines(row.deltas));
  return wanted.size === recorded.size && [...wanted].every(([id, quantity]) => recorded.get(id) === quantity);
}

function blocked(message: string): { refusal: OrderEditRefusal } {
  return { refusal: { code: 'ORDER_EDIT_BLOCKED', message } };
}

/** 커널의 «이 요청은 받을 수 없다» — 400 판정 거절과 인쇄 업체의 «멈출 수 없다». 그 밖(409 데이터 어긋남·503)은 거절이 아니다 */
function isKernelRefusal(error: unknown): boolean {
  return isBadRequestRefusal(error) || error instanceof PrintInProductionError || error instanceof PrintShippedError;
}

/**
 * 편집 «취소»(발송 전 취소 · 수량 줄이기) — K7 취소 커널(`OrderCancellation.request`)에 맡기는 위임 처리기.
 * 커널이 채널 판정 → 재전송 → 판정 → 인쇄 업체 취소(외부 HTTP) → 확정 순서를 쥐고 자기 트랜잭션을 연다. 미리보기는 커널이 요청 때
 * 하는 판정(`planCancellation`·`cancelScope`)을 잠그지 않고 먼저 불러 한국어로 거절하고, 환불 경로를 사람 말로 보인다.
 * 기록: 자사몰(`command`)은 커널이 쓴 취소 요청 행이 그대로 기록이고 관문은 `created_by` 만 채운다. 수기 주문(`core`)은 커널이 편집
 * 기록을 쓰지 않으므로 관문이 같은 `cancel_line` 모양으로 한 행 쓴다.
 * 돈 없는 취소(`free`, CS 허브 PR2c): 고른 줄이 모두 core 가 더한 0원 줄이면 커널은 채널과 상관없이 core 에서 돈 없이 취소한다(채널 요청·
 * 환불 기록 없음). 관문도 같은 판정으로 판매자센터·채널 줄 번호 거절을 건너뛰고, 기록은 수기 갈래처럼 그 키의 취소 행으로 쓴다.
 * `preview`·`kernelDone` 은 행을 잠그지도 쓰지도 않는다 — 관문 트랜잭션은 `delegate` 전에 어떤 행도 잠그거나 쓰지 않는다(커널이 다른
 * 연결에서 그 행을 잠근다). `settle` 은 커널이 커밋한 뒤에 돌고 쓸 수 있다(자사몰 행의 `created_by`).
 * 같은 키의 재시도에서 본문이 첫 요청과 다른지는 수기·돈 없는 갈래는 커널(`validateCancellationReplay`)이, 자사몰 갈래는 `settle` 이,
 * 갈래를 바꾼 재시도는 `kernelDone` 이 판정한다.
 */
@Injectable()
export class CancelEditHandler implements DelegatedOrderEditHandler<'cancel'> {
  readonly mode = 'delegated' as const;
  readonly kind = 'cancel';
  readonly permission: Permission = 'order.order.cancel';

  constructor(
    private readonly cancellation: OrderCancellation,
    private readonly cancelRequests: ChannelCancelRequestReader,
    private readonly targets: OrderEditTargetReader,
  ) {}

  async preview(tx: DbTx, salesOrderId: string, edit: CancelEdit): Promise<HandlerPreview<null>> {
    const facts = await this.targets.cancelFacts(tx, salesOrderId);
    const capability = cancellationCapabilityOf(facts.salesChannel);
    const route = await this.routeFor(tx, salesOrderId, facts.salesChannel, edit);
    const extraSend = await this.targets.extraSendLineIds(tx, salesOrderId);
    // 보낼 것 더하기 줄과 다른 줄이 섞인 고르기 — 커널은 채널 경로로 보내 더한 줄(채널 줄 번호 없음)에서 거절한다. 판매자센터 안내보다
    // 먼저 알린다. 교환 줄은 세지 않는다 — 따로 취소할 수도 없어 커널의 교환 줄 거절로 간다
    const picked = edit.lines?.map((line) => line.salesOrderLineId) ?? [];
    const mixesExtraSend = picked.some((id) => extraSend.has(id)) && picked.some((id) => !extraSend.has(id));
    if (mixesExtraSend && (route === 'command' || route === 'seller_center')) {
      return blocked('보낼 것 더하기로 더한 줄은 따로 취소하세요');
    }
    if (route === 'seller_center') return blocked(sellerCenterMessage(facts.salesChannel));

    const lineById = new Map(facts.lines.map((line) => [line.id, line]));
    if (edit.lines) {
      const ids = edit.lines.map((line) => line.salesOrderLineId);
      if (new Set(ids).size !== ids.length) return blocked('같은 줄을 두 번 골랐습니다');
      // planCancellation 은 남의 줄에 500 을 던지므로 먼저 거른다
      if (ids.some((id) => !lineById.has(id))) {
        return { refusal: { code: 'ORDER_EDIT_TARGET_NOT_IN_ORDER', message: '이 주문의 상품 줄이 아닙니다' } };
      }
    }
    // 돈 없는 취소엔 돌려줄 돈이 없다 — 커널(`requestCoreSettled`)과 같은 문구로 먼저 거절한다
    if (edit.alreadyRefundedAmount !== undefined && route === 'free') {
      return blocked('더한 줄의 취소엔 이미 돌려준 금액을 적지 않습니다');
    }
    if (edit.alreadyRefundedAmount !== undefined && !capability.acceptsAlreadyRefundedOffset) {
      return blocked('이미 돌려준 금액은 자사몰 주문의 수량 줄이기에만 적을 수 있습니다');
    }

    let plan: CancellationPlan;
    try {
      plan = await this.cancellation.plan(salesOrderId, edit.lines, tx);
    } catch (error) {
      if (isBadRequestRefusal(error)) return blocked(errorDetail(error));
      throw error;
    }
    const { scope, convertedFromFull } = cancelScope(edit.lines, plan, 'operator');
    if (edit.alreadyRefundedAmount !== undefined && scope === 'full') {
      return blocked('이미 돌려준 금액은 일부 취소에만 적을 수 있습니다 — 전체 취소는 남은 결제 금액이 환불됩니다');
    }
    if (route === 'core' && !edit.lines && plan.hasShippedQuantity) {
      return blocked('이미 나간 상품이 있어 주문 전체를 취소할 수 없습니다. 수량 줄이기로 남은 것만 취소하세요');
    }
    if (route === 'command' && scope === 'partial') {
      const withoutChannelItem = plan.lines.filter((line) => !lineById.get(line.salesOrderLineId)?.channelOrderItemId);
      // 주문 전체 취소가 «남은 것만»으로 바뀌어(31번 전환) 아직 안 나간 더한 줄이 딸려 온 경우 — 그 줄을 먼저 돈 없이 따로 취소하면 된다
      if (convertedFromFull && withoutChannelItem.some((line) => extraSend.has(line.salesOrderLineId))) {
        return blocked('보낼 것 더하기로 더한 줄이 남아 있습니다 — 그 줄을 먼저 따로 취소하세요');
      }
      if (withoutChannelItem.length > 0)
        return blocked('채널 줄 번호가 없는 상품은 자사몰에 취소를 요청할 수 없습니다');
    }

    // 커널의 인쇄 gate(`partialLineIds`)와 같은 판정 — 요청한 줄의 수량이 그 줄 주문 수량보다 적으면 인쇄 업체 주문을 쪼갤 수 없어 거절된다
    if (edit.lines) {
      const printWhole = new Set(await this.targets.printWholeLineIds(tx, salesOrderId));
      const asked = quantityByLine(edit.lines);
      const partialPrint = [...asked].some(
        ([id, quantity]) => printWhole.has(id) && quantity < (lineById.get(id)?.quantity ?? 0),
      );
      if (partialPrint) return blocked('인쇄 상품은 일부 수량만 취소할 수 없습니다. 그 줄 전체를 취소하세요');
    }

    const planLines = [...plan.lines].sort((a, b) =>
      a.salesOrderLineId < b.salesOrderLineId ? -1 : a.salesOrderLineId > b.salesOrderLineId ? 1 : 0,
    );
    const planLineIds = new Set(planLines.map((line) => line.salesOrderLineId));
    const printLineIds = await this.targets.livePrintLineIds(tx, salesOrderId);
    // 커널의 인쇄 gate 는 요청의 줄로 부른다 — 줄이 없으면(전체) 주문의 인쇄 전부
    const livePrints = edit.lines ? printLineIds.filter((id) => planLineIds.has(id)).length : printLineIds.length;
    const boxes = await this.targets.liveShipmentsOfLines(tx, [...planLineIds]);
    let boxesInWork = 0;
    // 커널과 같은 판정: shipment-planning.service.ts cancelOutstanding 의 requirePermission(SHIPMENT_REOPEN)(대기·이탈·`readiness.steps.length`)과
    // cancel-readiness.ts 의 steps(작업 제외·송장 무효·`revert_planned`) — 손질 없는 작성 중 상자만 묻지 않는다. 효과 문구는 작업이 걸린 상자만 센다
    let needsReopen = false;
    for (const box of boxes) {
      const inWork = box.status === 'recovery_required' || (await this.targets.boxWorkRefusal(tx, box.id)) !== null;
      if (inWork) boxesInWork++;
      if (inWork || box.status !== 'draft') needsReopen = true;
    }
    const versions = await this.targets.shipmentVersions(
      tx,
      boxes.map((box) => box.id),
    );
    const order = await this.targets.orderState(tx, salesOrderId);
    // 상자 없는 일부 취소는 상태·상자·인쇄·요청한 줄을 바꾸지 않는다 — 앞선 취소(행·줄마다 취소 수량)를 지문에 넣어야 같은 토큰이 새 키로
    // 두 번 지나가지 않는다(자사몰이면 두 번째 채널 취소 = 두 번째 자동 환불)
    const history = await this.targets.cancelHistory(tx, salesOrderId);
    // 미리보기 뒤에 송장이 올라오면 안내가 달라지므로 지문에도 넣는다
    const waybills = await this.targets.uploadedWaybills(tx, salesOrderId);
    const coreAdded = await this.targets.coreAddedLineIds(tx, salesOrderId, [...planLineIds]);
    const cancelled = new Map(history.cancelledByLine);
    const uploadedWaybills = uploadedWaybillsOf(
      planLines
        .filter((line) => !coreAdded.has(line.salesOrderLineId))
        .map((line) => {
          const ordered = lineById.get(line.salesOrderLineId);
          return {
            salesOrderLineId: line.salesOrderLineId,
            productName: ordered?.productName ?? line.salesOrderLineId,
            quantity: line.quantity,
            remaining: (ordered?.quantity ?? line.quantity) - (cancelled.get(line.salesOrderLineId) ?? 0),
          };
        }),
      waybills,
    );
    const shipped = sellmateShippedRefusal(uploadedWaybills, facts.walletIntentId !== null);
    if (shipped) return { refusal: { code: 'ORDER_EDIT_SELLMATE_SHIPPED', message: shipped } };

    return {
      refusal: null,
      fingerprint: {
        status: order?.status ?? null,
        scope,
        lines: planLines,
        prints: printLineIds,
        boxes: versions.map((box) => [box.id, box.status, box.manifestVersion, box.reservationVersion]),
        cancellations: history.cancellationIds,
        cancelRequests: history.cancelRequestIds,
        cancelled: history.cancelledByLine,
        ...(waybills.length > 0 && { uploadedWaybills: waybills }),
      },
      effects: cancelEffects({
        route,
        scope,
        convertedFromFull,
        lines: planLines.map((line) => ({
          productName: lineById.get(line.salesOrderLineId)?.productName ?? line.salesOrderLineId,
          quantity: line.quantity,
        })),
        alreadyRefundedAmount: edit.alreadyRefundedAmount ?? null,
        coreEstimate: route === 'core' && scope === 'partial' ? coreEstimateOf(facts, planLines) : null,
        livePrints,
        boxesInWork,
        uploadedWaybills,
      }),
      // 수기·돈 없는 갈래는 상자 취소를 사람 권한으로 한다. 자사몰 갈래는 커널이 시스템 행위자로 상자를 취소한다
      permissions: (route === 'core' || route === 'free') && needsReopen ? [REOPEN] : [],
      plan: null,
    };
  }

  /**
   * 커널이 이 키로 남긴 것 — 자사몰 갈래는 취소 요청 행, 수기·돈 없는 갈래는 그 키의 취소 행. 같은 키가 갈래를 바꿔 다시 오면(돈 없는
   * 취소 ↔ 자사몰 채널 취소) 커널은 대조하지 않는다 — 갈래마다 자기 재생 기록만 보므로 두 번째 취소(채널 취소면 자동 환불까지)가
   * 같은 키로 일어난다. 커널을 부르기 전에 여기서 409 로 막는다
   */
  async kernelDone(tx: DbTx, salesOrderId: string, kernelKey: string, edit: CancelEdit): Promise<boolean> {
    const facts = await this.targets.cancelFacts(tx, salesOrderId);
    const route = await this.routeFor(tx, salesOrderId, facts.salesChannel, edit);
    const channelRoute = cancellationCapabilityOf(facts.salesChannel).cancel;
    const request =
      channelRoute === 'command' ? await this.cancelRequests.findBySourceKey(salesOrderId, kernelKey, tx) : null;
    const cancellation = await this.targets.coreCancellationOfKey(tx, salesOrderId, kernelKey);
    // 채널 갈래(자사몰·판매자센터)는 관문 키로 취소 행을 남기지 않는다 — 채널 취소의 취소 행 키는 `cancel-request:<요청 id>` 다.
    // 그러니 이 키의 취소 행은 앞선 돈 없는 취소의 것이다
    if (route === 'command' || route === 'seller_center') {
      if (cancellation) throw new OrderEditReplayMismatchError();
      return request !== null;
    }
    if (request) throw new OrderEditReplayMismatchError();
    return cancellation !== null;
  }

  async delegate(ctx: ApplyContext, edit: CancelEdit): Promise<void> {
    const requestChannel = REQUEST_CHANNEL_CODES.find((code) => code === ctx.requestChannel);
    const reasonDetail = orderEditNote(ctx.reason, ctx.note);
    // 넘치면 상자가 있는 주문에서 커널의 상자 작업 기록 insert 가 DB 오류(500)로 죽는다 — 커널을 부르기 전에 거절한다(글자 수는 Postgres 처럼 코드 포인트)
    if (reasonDetail && Array.from(reasonDetail).length > REASON_DETAIL_MAX) {
      throw new OrderEditRefusedError({
        code: 'ORDER_EDIT_BLOCKED',
        message: '사유와 메모를 합쳐 500자를 넘을 수 없습니다. 메모를 줄여 주세요',
      });
    }
    try {
      // 결과는 쓰지 않는다 — 기록은 settle 이 DB 에서 읽는다(재시도 갈래와 한 길)
      await this.cancellation.request({
        requester: { kind: 'operator', actorId: ctx.actor.id },
        actorRoles: ctx.actor.roles,
        salesOrderId: ctx.salesOrderId,
        sourceKey: ctx.kernelKey,
        reasonCode: edit.cancelReason,
        ...(reasonDetail ? { reasonDetail } : {}),
        ...(requestChannel ? { requestChannel } : {}),
        ...(edit.lines ? { lines: edit.lines } : {}),
        ...(edit.alreadyRefundedAmount !== undefined ? { alreadyRefundedAmount: edit.alreadyRefundedAmount } : {}),
      });
    } catch (error) {
      if (isKernelRefusal(error)) {
        throw new OrderEditRefusedError({
          code: error instanceof SellmateShippedError ? 'ORDER_EDIT_SELLMATE_SHIPPED' : 'ORDER_EDIT_BLOCKED',
          message: errorDetail(error),
        });
      }
      throw error;
    }
  }

  async settle(tx: DbTx, ctx: ApplyContext, edit: CancelEdit): Promise<DelegatedSettled> {
    const facts = await this.targets.cancelFacts(tx, ctx.salesOrderId);
    const route = await this.routeFor(tx, ctx.salesOrderId, facts.salesChannel, edit);
    if (route === 'command') {
      const row = await this.cancelRequests.findBySourceKey(ctx.salesOrderId, ctx.kernelKey, tx);
      if (!row) throw new Error('cancel kernel left no result for key');
      // 커널이 끝난 뒤 관문 기록 전에 죽고 같은 키가 다른 본문으로 다시 오면, 자사몰 커널은 첫 요청의 행을 돌려준다 — 성공으로 적지 않는다
      if (!sameCommandRequest(row, edit)) throw new OrderEditReplayMismatchError();
      // 커널 행이 곧 기록이다(설계 §5.3) — 행위자는 metadata.request.requestedBy 에만 있어 관문이 created_by 를 채운다
      await tx
        .update(wmsTables.salesOrderAmendments)
        .set({ createdBy: ctx.actor.id })
        .where(and(eq(wmsTables.salesOrderAmendments.id, row.id), isNull(wmsTables.salesOrderAmendments.createdBy)));
      return { amendmentId: row.id, status: row.status, deltas: [], links: [], relatedOrders: [], effects: [] };
    }
    // 수기·돈 없는 갈래 — 커널은 관문 기록을 쓰지 않는다. 그 키의 취소 행으로 관문이 같은 `cancel_line` 모양의 기록을 쓴다
    const cancellation = await this.targets.coreCancellationOfKey(tx, ctx.salesOrderId, ctx.kernelKey);
    if (!cancellation) throw new Error('cancel kernel left no result for key');
    const deltas: CancelRequestLine[] = cancellation.lines.map((line) => ({
      type: 'cancel_line',
      salesOrderLineId: line.salesOrderLineId,
      channelOrderItemId: line.channelOrderItemId,
      quantity: line.quantity,
    }));
    return {
      amendmentId: null,
      status: 'applied',
      deltas,
      links: [{ targetType: 'order_cancellation', targetId: cancellation.id, relationName: 'applied_by' }],
      relatedOrders: [],
      effects: [],
    };
  }

  /** 이 편집의 취소 경로 — `CancelRoute`. 읽기만 한다 */
  private async routeFor(tx: DbTx, salesOrderId: string, salesChannel: string, edit: CancelEdit): Promise<CancelRoute> {
    const channelRoute = cancellationCapabilityOf(salesChannel).cancel;
    const ids = edit.lines?.map((line) => line.salesOrderLineId) ?? [];
    const coreAdded = await this.targets.coreAddedLineIds(tx, salesOrderId, ids);
    const free = ids.length > 0 && ids.every((id) => coreAdded.has(id));
    return free ? 'free' : channelRoute;
  }
}

/** 수기 주문 일부 취소의 환불 추정액 — 커널의 환불 방침(`CancellationRefundManager.effectFor`)과 같은 계산기·같은 값. 0 이면 null */
function coreEstimateOf(facts: CancelFacts, cancelledLines: CancellationPlan['lines']): number | null {
  const { refundEstimateAmount } = calculatePartialCancellationRefund({
    salesChannel: facts.salesChannel,
    walletIntentId: facts.walletIntentId,
    totalAmount: facts.totalAmount,
    shippingFee: facts.shippingFee,
    allOrderLines: facts.lines.map((line) => ({ id: line.id, quantity: line.quantity, unitPrice: line.unitPrice })),
    cancelledLines,
  });
  // 계산기가 추정하지 못한 경우(수기 주문은 늘 CHANNEL_ORDER 로 0)엔 금액을 지어내지 않는다 — «환불 결정 대기» 안내
  return refundEstimateAmount > 0 ? refundEstimateAmount : null;
}
