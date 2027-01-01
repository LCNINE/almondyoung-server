import type { Permission } from '@app/authorization';
import type { DbTx } from '../inventory/schema/inventory.schema';
import type { AddressDto } from '../fulfillment/dto/address.dto';
import type { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import type { carrierEnum } from '../inventory/schema/inventory.schema';
import type { AllocationTier } from '../fulfillment/stock-allocation/allocate';
import type { CompositionItem } from '../product-matching/line-composition/line-composition';
import type { AmendmentLink, OperatorEditDelta } from '../sales-order/amendments/operator-edit-delta';
import type { CancelLine } from '../sales-order/order-cancellation/order-cancellation.types';
import type { ExtraSendReason } from '../sales-order/lines/core-added-line';

/** 택배사 — 스키마의 carrier enum 값 */
export type Carrier = (typeof carrierEnum.enumValues)[number];

/** 배송지 — 상자 수령인 스냅샷과 같은 칸(fulfillment 의 AddressDto) */
export type AddressInput = AddressDto;

/** 관문이 받는 편집 하나 — 종류(`kind`)마다 인자가 다르다. 편집 하나 = 호출 하나(설계 §5.2) */
export interface ShipmentMoveInput {
  shipmentLineId: string;
  qty: number;
}

/** 취소 편집의 사유 코드 — 관리자 취소 창의 코드(`CANCEL_CODES`) 중 사람이 고르는 넷 */
export const CANCEL_EDIT_REASONS = ['CUSTOMER_REQUEST', 'OUT_OF_STOCK', 'ADMIN_REQUEST', 'OTHER'] as const;
export type CancelEditReason = (typeof CANCEL_EDIT_REASONS)[number];

/**
 * 보낼 것 더하기의 줄 하나 — 재발송(누락·파손)은 이 주문의 줄(`resendOfLineId`), 샘플·서비스는 검색으로 고른 품목(`variantId`).
 * 둘 중 정확히 하나를 사유에 맞게 — DTO 는 칸마다만 검사하므로(둘 다·둘 다 없음이 지난다) 미리보기가 거절한다.
 */
export type SendExtraLineInput = { resendOfLineId?: string | null; variantId?: string | null; quantity: number };

export type OrderEditInput =
  | { kind: 'allocation_tier'; tier: AllocationTier; fulfillmentOrderItemIds?: string[] }
  | { kind: 'line_composition'; salesOrderLineId: string; items: CompositionItem[] }
  | { kind: 'split_unreserved'; shipmentId: string }
  | { kind: 'split'; shipmentId: string; moves: ShipmentMoveInput[]; newBoxFillsFirst?: boolean }
  | {
      kind: 'direct_delivery';
      shipmentId: string;
      supplierId: string;
      moves?: ShipmentMoveInput[];
      carrier?: Carrier;
      trackingNo?: string;
    }
  | { kind: 'direct_delivery_dispatch'; shipmentId: string; carrier: Carrier; trackingNo: string }
  | { kind: 'direct_delivery_return'; shipmentId: string }
  | { kind: 'recipient'; recipientSnapshot?: AddressInput; entrancePassword?: string }
  | { kind: 'consolidate'; shipmentId: string; withShipmentIds: string[] }
  // lines 가 없으면 주문 전체(발송 전 취소), 있으면 수량 줄이기
  | { kind: 'cancel'; cancelReason: CancelEditReason; lines?: CancelLine[]; alreadyRefundedAmount?: number }
  | { kind: 'send_extra'; reason: ExtraSendReason; lines: SendExtraLineInput[] };
export type OrderEditKind = OrderEditInput['kind'];
export type OrderEditInputOf<K extends OrderEditKind> = Extract<OrderEditInput, { kind: K }>;

export const ORDER_EDIT_REFUSALS = [
  'ORDER_EDIT_ORDER_CLOSED', // 취소·타임아웃된 주문
  'ORDER_EDIT_TARGET_NOT_IN_ORDER', // 다른 주문의 상자·라인·항목
  'ORDER_EDIT_BOX_NOT_DRAFT', // 작성 중이 아닌 상자 — «빼기로 되돌린 뒤 다시»
  'ORDER_EDIT_BOX_DISPATCHED', // 이미 나간 상자 — 배송 상태와 반품·교환 가능 여부 확인
  'ORDER_EDIT_BOX_UNAVAILABLE', // 실패·복구 중인 상자 — 작업 기록 확인
  'ORDER_EDIT_NOTHING_TO_CHANGE', // 적용해도 바뀌는 것이 없다
  'LINE_COMPOSITION_NO_REMAINING', // 취소되어 바꿀 판매 수량이 없는 줄
  'ORDER_EDIT_BOX_IN_WORK', // 송장 살아 있음·배치 작업 중·집품 수량 있음
  'ORDER_EDIT_BLOCKED', // 셀메이트에 넘긴 주문·입점사 상자 등 커널이 막는 대상
  'ORDER_EDIT_SELLMATE_SHIPPED', // 셀메이트 송장에 담긴 상품의 취소 — 회수는 셀메이트, 환불은 결제 상세
  'SEND_EXTRA_NO_REMAINING', // 처음 산 줄의 취소되지 않은 수량이 모두 0
  'SEND_EXTRA_RESEND_LIMIT',
  'SEND_EXTRA_SOURCE_CANCELLED',
  'ORDER_EDIT_NOT_PERMITTED', // 이 편집(또는 지금 상태)에 필요한 권한이 없다
] as const;
export type OrderEditRefusalCode = (typeof ORDER_EDIT_REFUSALS)[number];
export interface OrderEditRefusal {
  code: OrderEditRefusalCode;
  message: string;
}

/** 사람이 읽는 결과 한 줄 — 화면이 그대로 보인다 */
export interface OrderEditEffect {
  text: string;
  tone: 'neutral' | 'gain' | 'loss';
}

/**
 * 처리기의 미리보기. 거절이 아니면 `fingerprint` 가 «그 편집이 기대는 지금 상태»를 담는다 — 관문이 이것으로 토큰을 만들고,
 * 적용 때 같은 트랜잭션에서 다시 계산해 비교한다(다르면 409 `ORDER_EDIT_PREVIEW_STALE`).
 * `plan` 은 적용이 쓰는 값(대상 id·커널에 넘길 버전 등)을 미리보기가 읽은 대로 담은 것이다 — 관문이 토큰을 맞춰 본 그 미리보기의 계획을
 * 적용에 그대로 넘기므로 처리기는 적용에서 미리보기를 다시 부르거나 버전을 다시 읽지 않는다.
 */
export type HandlerPreview<P = unknown> =
  | { refusal: OrderEditRefusal }
  | {
      refusal: null;
      fingerprint: unknown;
      effects: OrderEditEffect[];
      /** 이 상태에서 커널이 더 요구하는 권한(처리기의 `permission` 말고). 없으면 [] */
      permissions: Permission[];
      plan: P;
    };

export interface ApplyContext {
  salesOrderId: string;
  actor: ShipmentPlanningActor;
  reason: string;
  reasonCode: string | null;
  note: string | null;
  /** 고객 요청 사유 코드가 요구하는 요청 경로 — 커널이 검증한다 */
  requestChannel: string | null;
  csCaseId: string | null;
  /** 커널 멱등 키 = `${idempotencyKey}:${kind}` — 같은 적용이 두 번 와도 커널도 한 번(설계 §5.2) */
  kernelKey: string;
}

/** 보고 있는 주문 말고 같은 편집이 닿은 다른 주문의 기록 한 행 — 관문이 같은 사유·메모·작업자로 쓴다 */
export interface RelatedOrderRecord {
  salesOrderId: string;
  deltas: OperatorEditDelta[];
  links: AmendmentLink[];
}

export interface HandlerApplied {
  deltas: OperatorEditDelta[];
  effects: OrderEditEffect[];
  links: AmendmentLink[];
  /** 다른 주문에 남길 기록 — 한 주문에 닿는 편집은 [] */
  relatedOrders: RelatedOrderRecord[];
  /** 커널이 이미 amendment 행을 썼으면 그 id — 관문은 두 번째 행을 쓰지 않는다(설계 §5.3) */
  amendmentId: string | null;
}

/** 관문 트랜잭션 안에서 커널을 부르는 처리기 — 미리보기는 읽기 전용 계산, 적용은 관문의 트랜잭션 안에서 커널을 부른다 */
export interface TransactionOrderEditHandler<K extends OrderEditKind = OrderEditKind, P = unknown> {
  readonly mode: 'transaction';
  readonly kind: K;
  /** 그 커널의 기존 라우트 권한 — 관문이 checkpoint 로 함께 확인한다 */
  readonly permission: Permission;
  preview(tx: DbTx, salesOrderId: string, edit: OrderEditInputOf<K>): Promise<HandlerPreview<P>>;
  /** `plan` = 같은 트랜잭션에서 관문이 토큰을 대조한 미리보기의 계획. 미리보기를 다시 부르거나 버전을 다시 읽지 않는다 */
  apply(tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<K>, plan: P): Promise<HandlerApplied>;
}

/**
 * 위임 처리기의 결과 — 기록 상태는 커널 결과를 그대로 옮긴다(설계 §5.2).
 * `effects` 는 커널 결과에서만 알 수 있는 효과(보통 []) — 응답 효과는 관문이 미리보기의 효과 뒤에 이것을 잇는다.
 */
export interface DelegatedSettled extends HandlerApplied {
  /** 기록 행의 상태. 관문이 쓴 행이면 'applied', 커널 행이면 그 행의 status(예: 'settling') */
  status: string;
}

/**
 * 커널이 자기 트랜잭션·외부 호출을 쥐는 편집(취소) — 관문 트랜잭션 밖에서 부르고 결과를 기록한다.
 * 관문은 커맨드 트랜잭션을 연 채로 `delegate` 를 부르고 커널은 다른 연결에서 판매주문·출고 행을 잠근다 — 그래서 `preview`·`kernelDone`
 * 은 행을 잠그지도 쓰지도 않고, 관문 트랜잭션은 `delegate` 전에 어떤 행도 잠그거나 쓰지 않는다(관문 트랜잭션이 그 행을 쥐면 자기 교착이다).
 * `settle` 은 커널이 커밋한 뒤에 돌아 써도 된다. 같은 키가 다른 본문으로 다시 오면 거절하는 것은 처리기의 몫이다 — 커널이 재생하며
 * 판정하지 않는 갈래는 `settle` 이 커널 결과와 본문을 대조한다.
 */
export interface DelegatedOrderEditHandler<K extends OrderEditKind = OrderEditKind> {
  readonly mode: 'delegated';
  readonly kind: K;
  /** 그 커널의 기존 라우트 권한 — 관문이 checkpoint 로 함께 확인한다 */
  readonly permission: Permission;
  /** 행을 잠그지도 쓰지도 않는다 */
  preview(tx: DbTx, salesOrderId: string, edit: OrderEditInputOf<K>): Promise<HandlerPreview<null>>;
  /**
   * 이 커널 키로 커널이 이미 무언가를 남겼나 — 재시도(커널은 끝났고 관문 기록은 못 했다)를 알아본다. 본문은 커널의 갈래가 본문에 따라
   * 갈릴 때 어느 갈래의 기록을 볼지 고르는 데 쓴다. 같은 키가 다른 갈래의 기록을 이미 남겼으면 409 를 던질 수 있다(커널을 부르기 전).
   * 행을 잠그지도 쓰지도 않는다
   */
  kernelDone(tx: DbTx, salesOrderId: string, kernelKey: string, edit: OrderEditInputOf<K>): Promise<boolean>;
  /** 커널을 부른다 — 커널이 자기 트랜잭션을 연다. 같은 키면 커널이 재생한다. 커널 거절은 OrderEditRefusedError */
  delegate(ctx: ApplyContext, edit: OrderEditInputOf<K>): Promise<void>;
  /**
   * 커널이 그 키로 남긴 결과를 기록할 것으로 옮긴다. 결과가 없으면 던진다(커널 버그). 커널이 커밋한 뒤에 돌므로 쓸 수 있다(예: 커널 행의
   * `created_by`). 커널이 본문을 대조하지 않는 갈래면 결과가 이 본문의 것인지 여기서 보고, 다르면 409 를 던진다
   */
  settle(tx: DbTx, ctx: ApplyContext, edit: OrderEditInputOf<K>): Promise<DelegatedSettled>;
}

/** 처리기 — 관문 트랜잭션 안의 커널(`transaction`) 또는 자기 트랜잭션을 쥐는 커널(`delegated`) */
export type OrderEditHandler = TransactionOrderEditHandler | DelegatedOrderEditHandler;

/** 처리기 등록부 주입 토큰 — 모듈이 처리기 배열을 넘긴다 */
export const ORDER_EDIT_HANDLERS = Symbol('ORDER_EDIT_HANDLERS');

export interface OrderEditPreviewResult {
  kind: OrderEditKind;
  allowed: boolean;
  refusal: OrderEditRefusal | null;
  token: string | null;
  effects: OrderEditEffect[];
}

export interface OrderEditApplyResult {
  kind: OrderEditKind;
  amendmentId: string;
  /** `relatedOrders` 순서대로 쓴 다른 주문의 편집 기록 id */
  relatedAmendmentIds: string[];
  /** 기록 상태 — 트랜잭션 편집은 'applied', 위임 편집은 커널 결과(예: 자사몰 취소는 'settling') */
  status: string;
  effects: OrderEditEffect[];
}
