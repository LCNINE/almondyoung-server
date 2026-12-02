import type { Permission } from '@app/authorization';
import type { DbTx } from '../inventory/schema/inventory.schema';
import type { AddressDto } from '../fulfillment/dto/address.dto';
import type { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import type { carrierEnum } from '../inventory/schema/inventory.schema';
import type { AllocationTier } from '../fulfillment/stock-allocation/allocate';
import type { CompositionItem } from '../product-matching/line-composition/line-composition';
import type { AmendmentLink, OperatorEditDelta } from '../sales-order/amendments/operator-edit-delta';

/** 택배사 — 스키마의 carrier enum 값 */
export type Carrier = (typeof carrierEnum.enumValues)[number];

/** 배송지 — 상자 수령인 스냅샷과 같은 칸(fulfillment 의 AddressDto) */
export type AddressInput = AddressDto;

/** 관문이 받는 편집 하나 — 종류(`kind`)마다 인자가 다르다. 편집 하나 = 호출 하나(설계 §5.2) */
export interface ShipmentMoveInput {
  shipmentLineId: string;
  qty: number;
}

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
  | { kind: 'consolidate'; shipmentId: string; withShipmentIds: string[] };
export type OrderEditKind = OrderEditInput['kind'];
export type OrderEditInputOf<K extends OrderEditKind> = Extract<OrderEditInput, { kind: K }>;

export const ORDER_EDIT_REFUSALS = [
  'ORDER_EDIT_ORDER_CLOSED', // 취소·타임아웃된 주문
  'ORDER_EDIT_TARGET_NOT_IN_ORDER', // 다른 주문의 상자·라인·항목
  'ORDER_EDIT_BOX_NOT_DRAFT', // 작성 중이 아닌 상자 — «빼기로 되돌린 뒤 다시»
  'ORDER_EDIT_NOTHING_TO_CHANGE', // 적용해도 바뀌는 것이 없다
  'ORDER_EDIT_BOX_IN_WORK', // 송장 살아 있음·배치 작업 중·집품 수량 있음
  'ORDER_EDIT_BLOCKED', // 셀메이트에 넘긴 주문·입점사 상자 등 커널이 막는 대상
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

/** 처리기 — 지금은 트랜잭션 처리기뿐이다 */
export type OrderEditHandler = TransactionOrderEditHandler;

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
  effects: OrderEditEffect[];
}
