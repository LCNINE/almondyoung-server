import {
  ChannelCancelRequestedPayload,
  ChannelReturnCancelledPayload,
  ChannelReturnRequestedPayload,
  ChannelReturnPrepaidPayload,
  ChannelReturnSettledPayload,
  OrderCancelledPayload,
  OrderModifiedCancelRequest,
  OrderRefundCreatedPayload,
  SalesChannel,
  ShippingAddress,
} from '@packages/event-contracts/streams';

export const CHANNEL_ORDER_SOURCE = Symbol('CHANNEL_ORDER_SOURCE');

/**
 * 채널 주문 source — 채널 API 를 **채널 원어 스냅샷**으로 옮기는 것까지가 전부다 (ADR-0031, 후보 2).
 *
 * 이 port 가 좁은 것이 요점이다. 전에는 provider 가 완성된 `OrderCreatedPayload` 를 요구했고,
 * 그래서 새 채널을 붙이려면 Core 계약 전체(orderId 발급 · 주소 정규화 · 식별 해석 · 격리 정책)를
 * 다시 구현해야 했다. 더 나쁜 것은 **식별 해석을 걸 자리가 없었다**는 점이다 — Medusa 는 metadata
 * 를 동기로 읽으면 끝이지만 네이버·쿠팡은 Core 조회가 필요하다.
 *
 * 이제 그 공통 부분은 `ChannelOrderTranslator` 가 갖고, source 는 채널이 실제로 말하는 것만 낸다.
 */

/** 채널이 판정할 수 있는 결제 상태. "그래서 판매주문을 만들 것인가" 는 수집 module 의 정책이다. */
export type ChannelPaymentState =
  /** 결제 실패 위험을 벗어났다 — Core 판매주문 후보. (CONTEXT §Payment Accepted) */
  | 'accepted'
  /** 아직 아니다. 지금은 수집하지 않지만 나중에 `accepted` 가 될 수 있다. */
  | 'pending'
  /** 취소/환불 등으로 끝났다. 새 판매주문을 만들지 않는다. */
  | 'terminal';

export interface ChannelOrderLineSnapshot {
  /** provider 소유의 주문 라인 식별자. 발송처리 명령이 이 값을 되돌려준다. */
  channelOrderItemId: string;
  /** provider 소유의 리스팅/상품 식별자. `lineIdentity: 'mapped'` 채널의 조회 키다. */
  channelProductId?: string;
  /**
   * `lineIdentity: 'embedded'` 채널이 자기 안에 심어둔 우리 식별자. source 가 꺼내는 자리는
   * 채널마다 다르지만(Medusa variant metadata, 네이버 판매자관리코드 …), 없을 때 무엇을 할지의
   * **정책**은 수집 module 이 갖는다.
   */
  embeddedVariantId?: string;
  embeddedMasterId?: string;
  embeddedVersionId?: string;
  productName: string;
  quantity: number;
  unitPrice: number;
  fulfillmentKind?: 'physical' | 'digital';
  requiresShipping?: boolean;
  almondDesignId?: string;
  printFileId?: string;
  addonGroupKey?: string;
  addonOfKey?: string;
  /**
   * 채널에서 이미 취소된 라인. **스냅샷에서 빼지 않고 표시만 한다** — 빼면 변경 해시가 달라져
   * 부분취소가 `collected_order_modification_not_accepted` 로 오격리되고, 그 사유는 replay 가
   * 거부한다 (`order-poller.orchestrator.ts:271`).
   */
  cancelled?: boolean;
}

/** 마켓이 이미 판 줄 하나 — 마켓에 보낼 재고를 정할 때만 쓴다 (#1246). 변경 해시와 이벤트에는 들어가지 않는다. */
export interface MarketStockLine {
  channelItemId: string;
  /** core 에 이 주문이 없으면 마켓 재고에서 빠진 채 우리가 모르는 수량. 취소·반품으로 끝난 줄은 0. */
  unsettledQuantity: number;
  /** 우리가 수집한 주문일 때만 센다. 쿠팡 상품준비중 주문은 셀메이트가 가져간 것일 수 있다. */
  onlyIfCollected?: true;
  /** 네이버 원상품번호 — 재고 API 가 요구한다. */
  parentProductId?: string;
}

export interface MarketOrder {
  externalOrderId: string;
  lines: MarketStockLine[];
}

/** 취소로 끝났는데 채널이 내용을 돌려주지 않아 스냅샷이 없는 주문. */
export interface CancelledChannelOrder extends MarketOrder {
  sourceUpdatedAt: string;
  lifecycle: LifecycleObservation[];
}

/** 반품 관측 payload — 채널 키(`orderId`·`salesChannel`·`externalOrderId`)는 오케스트레이터가 붙인다. */
export type ReturnObservationPayload<P> = Omit<P, 'orderId' | 'salesChannel' | 'externalOrderId'>;

/**
 * 마켓 고객 취소요청 관측 payload — 반품 관측과 같이 채널 키는 오케스트레이터가 붙인다.
 * `channelRequestRef`(승인 API 대상)·`channelRequestKey`(요청 하나의 중복 판정 식별)는 source 가 채운다.
 */
export type CancelRequestObservationPayload = Omit<
  ChannelCancelRequestedPayload,
  'orderId' | 'salesChannel' | 'externalOrderId'
>;

interface LifecycleObservationBase {
  /** 같은 관측을 두 번 세지 않기 위한 채널 내 안정 키. 예: `cancelled`, `refund:<refundId>`. */
  eventKey: string;
  rawEvent: Record<string, unknown>;
}

/**
 * 이미 수집된 주문에 대한 사후 사건 관측. `eventType` 과 `payload` 가 짝을 이루는 판별 유니온이다
 * — 취소 항목에 환불 payload 를 담는 조합이 컴파일되지 않는다.
 *
 * `orderId` 는 없다. 채널은 Core 판매주문 ID 를 모르고, 수집 module 이 매핑에서 채운다.
 */
export type LifecycleObservation = LifecycleObservationBase &
  (
    | { eventType: 'OrderCancelled'; payload: Omit<OrderCancelledPayload, 'orderId'> }
    | { eventType: 'OrderRefundCreated'; payload: Omit<OrderRefundCreatedPayload, 'orderId'> }
    | { eventType: 'ChannelCancelRequested'; payload: CancelRequestObservationPayload }
    | { eventType: 'ChannelReturnRequested'; payload: ReturnObservationPayload<ChannelReturnRequestedPayload> }
    | { eventType: 'ChannelReturnCancelled'; payload: ReturnObservationPayload<ChannelReturnCancelledPayload> }
    | { eventType: 'ChannelReturnPrepaid'; payload: ReturnObservationPayload<ChannelReturnPrepaidPayload> }
    | { eventType: 'ChannelReturnSettled'; payload: ReturnObservationPayload<ChannelReturnSettledPayload> }
  );

export interface ChannelOrderSnapshot {
  externalOrderId: string;
  /** 증분 수집의 watermark 근거. 채널이 말하는 마지막 변경 시각. */
  sourceUpdatedAt: string;
  paymentState: ChannelPaymentState;
  displayOrderNo?: string;
  /** 내부 user-service 사용자 UUID. 비-로그인 채널이나 미링크 고객은 null. */
  customerId: string | null;
  email?: string;
  walletIntentId?: string;
  lines: ChannelOrderLineSnapshot[];
  amounts: {
    /** **계약 총액** — 살아있는 라인만. Core `OrderCreated.totalAmount` 가 이 값이다. */
    total: number;
    subtotal: number;
    shipping: number;
    discount: number;
    /** 포인트는 할인이 아니라 결제수단이라 `total` 에 포함돼 있다. */
    points?: number;
    currency: string;
    /**
     * **해시 총액** — 취소된 라인까지 포함한 전 라인 합계. 계약 총액과 목적이 다르다.
     *
     * `changes.totalAmount` 는 `polling_change_hashes` 의 입력이라 **취소로 값이 움직이면
     * 안 된다** — 움직이면 부분취소가 `collected_order_modification_not_accepted` 로 오격리되고
     * 그 사유는 replay 가 거부한다(`order-poller.orchestrator.ts` 의 `not_replayable`).
     * `total` 은 반대로 취소분을 빼야 Core 합계가 부풀지 않는다. 그래서 두 값을 나눈다.
     *
     * **선택 필드인 것이 요점이다.** Medusa 는 `cancelled` 라인 개념이 없어 이 값을 세팅하지
     * 않고, translator 가 `total` 로 폴백하므로 Medusa 의 해시 입력이 바이트 단위로 그대로다.
     */
    allLinesTotal?: number;
  };
  shippingAddress: ShippingAddress;
  /**
   * 공동현관 비밀번호. `shippingAddress` 의 멤버가 아니라 **의도적으로 형제 필드**다 — 주소
   * 스냅샷은 downstream(`sales_orders.shipping_address` / `shipments.recipient_snapshot`)에
   * jsonb 로 영구 복사되고 합배송 그룹핑 키에도 쓰인다. 비번이 그 안에 섞이면 같이 영구
   * 저장되고 그룹핑 키를 오염시키므로 별도 슬롯으로 흘려보낸다.
   */
  entrancePassword?: string;
  /**
   * 우리 부분취소 명령(`CancelChannelOrder`)의 채널 쪽 진행 기록 (#1016 35번 PR-C). Medusa 만 낸다.
   * **비면 키를 두지 않는다** — 이 값은 `changes`(해시 입력)에도 들어가는데 빈 배열·undefined 키도
   * `stableStringify` 결과를 바꿔 배포 직후 모든 Medusa 주문이 `OrderModified` 를 낸다.
   */
  cancelRequests?: OrderModifiedCancelRequest[];
  /**
   * 채널이 주문을 취소했다 — 재수집 스냅샷이 core 의 정산 중 요청을 닫는 근거(#1016 36번 PR 6). 아니면 키를 두지 않는다.
   * **`changes`(해시 입력)에는 넣지 않는다** — 넣으면 배포 직후 취소된 Medusa 주문이 전부 `OrderModified` 를 다시 낸다.
   */
  orderCancelled?: true;
  createdAt: string;
  /** 마켓 재고 계산용 줄. 네이버·쿠팡만 낸다. */
  marketStock?: MarketStockLine[];
  lifecycle: LifecycleObservation[];
  /** 격리 시 운영자가 볼 채널 원본. */
  raw: Record<string, unknown>;
}

export interface ChannelOrderSource {
  readonly channel: SalesChannel;
  fetchOrders(since: Date | null): Promise<ChannelOrderSnapshot[]>;
}

/** 격리 건을 운영자가 재처리할 수 있는 source. 단건 조회를 제공한다. */
export interface ReplayableChannelOrderSource extends ChannelOrderSource {
  fetchOrder(externalOrderId: string): Promise<ChannelOrderSnapshot | null>;
}

export function isReplayableSource(source: ChannelOrderSource): source is ReplayableChannelOrderSource {
  return typeof (source as ReplayableChannelOrderSource).fetchOrder === 'function';
}

/** 매 주기 열린 주문을 통째로 훑는 source. 남긴 주문이 목록에 없으면 다른 상태로 넘어간 것이다. */
export interface RescanningChannelOrderSource extends ReplayableChannelOrderSource {
  readonly rescansOpenOrders: true;
}

export function isRescanningSource(source: ChannelOrderSource): source is RescanningChannelOrderSource {
  return 'rescansOpenOrders' in source && source.rescansOpenOrders === true;
}

/** 창 안에서 단건 조회에 실패한 주문 (#1016 1번 행). 삼키면 다른 주문이 워터마크를 밀어 그 주문이 조용히 사라진다. */
export interface ChannelOrderFetchFailure {
  externalOrderId: string;
  /** 변경 피드가 알려 준 그 주문의 변경 시각 — 워터마크 근거다. */
  changedAt: string;
  error: string;
}

/**
 * **닫힌 조회 창**을 쓰는 source. 워터마크가 항목 없이도 전진할 수 있게 창의 끝을 함께 보고한다.
 *
 * 왜 필요한가: 네이버 변경 피드는 `[since, since+24h]` 로 창이 닫힌다. 그 창 안에 아무 변경도
 * 없으면 항목이 0건이고, 오케스트레이터의 워터마크는 `null` 로 남는다. `sync-status.service.ts`
 * 의 `recordSyncComplete` 는 `watermark === null` 이면 `lastSyncAt` 을 **갱신하지 않으므로**
 * 다음 주기가 같은 닫힌 창을 다시 묻는다 — 조용한 24시간이 수집을 영구히 정지시킨다.
 *
 * 창이 `now` 에서 끝났다면(아직 열려 있다면) `null` 을 보고한다. 그 경우는 창이 시간과 함께
 * 자라므로 영구 정지가 아니고, 성급히 전진시키면 경계 근처 변경을 잃는다.
 *
 * Medusa 는 `since` 이후 전부를 훑는 열린 질의라 이 계약을 구현하지 않는다 — 즉 이 필드는
 * Medusa 경로에 존재하지 않고, 오케스트레이터도 그 경로에서는 예전 그대로 동작한다.
 */
export interface WindowedFetchResult {
  snapshots: ChannelOrderSnapshot[];
  fetchFailures: ChannelOrderFetchFailure[];
  /** 방금 **끝까지 훑은** 닫힌 창의 끝. 창이 열려 있거나 페이징이 잘렸으면 `null`. */
  completedWindowEnd: Date | null;
  /**
   * 현재 시각까지의 변경을 다 읽었는가 (#1246). `false` 면 마켓이 판 것을 아직 다 모르므로 0 이 아닌 재고를 보내지 않는다.
   * 조회에 실패한 주문은 이 값을 바꾸지 않는다 — 주문 하나가 채널 전체의 재고 전송을 멈추면 안 된다.
   */
  caughtUp: boolean;
  cancelledOrders?: CancelledChannelOrder[];
}

export interface WindowedChannelOrderSource extends ChannelOrderSource {
  fetchOrdersInWindow(since: Date | null): Promise<WindowedFetchResult>;
}

export function isWindowedSource(source: ChannelOrderSource): source is WindowedChannelOrderSource {
  return typeof (source as WindowedChannelOrderSource).fetchOrdersInWindow === 'function';
}

/**
 * 수집이 커밋된 주문을 채널 쪽에서 «접수됨» 상태로 넘기는 source (쿠팡 결제완료 → 상품준비중, 네이버 발주확인).
 * 오케스트레이터가 항목 루프 뒤에 한 번 부른다. 실패는 주기를 바꾸지 않고 다음 주기가 다시 넘긴다. Medusa 는 구현하지 않는다.
 */
export interface AcknowledgingChannelOrderSource extends ChannelOrderSource {
  acknowledgeCollected(externalOrderIds: string[]): Promise<void>;
  /**
   * 채널에 아직 접수되지 않은 채 남은 주문번호. 접수에 실패한 주문이 다음 조회에 저절로 다시 나오지 않는 채널만 구현한다
   * (네이버 변경 피드. 쿠팡은 결제완료 목록을 매번 훑어 필요 없다). 우리가 수집하지 않은 주문도 섞여 있다.
   */
  listUnacknowledged?(): Promise<string[]>;
}

export function isAcknowledgingSource(source: ChannelOrderSource): source is AcknowledgingChannelOrderSource {
  return 'acknowledgeCollected' in source && typeof source.acknowledgeCollected === 'function';
}
