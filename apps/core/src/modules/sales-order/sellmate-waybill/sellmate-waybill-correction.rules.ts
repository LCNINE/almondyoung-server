// 임시: WMS 출고가 시작되면 지운다(셀메이트 업로드 송장 정정)
import { createHash } from 'node:crypto';
import type { CarrierCode } from '../../fulfillment/waybill/carrier/carrier-gateway.interface';

export type SellmateWaybillCorrectionKind = 'void' | 'restore' | 'replace' | 'reassign';

export type SellmateWaybillCorrectionErrorCode =
  | 'SELLMATE_WAYBILL_ALREADY_VOIDED'
  | 'SELLMATE_WAYBILL_NOT_VOIDED'
  | 'SELLMATE_WAYBILL_TRACKING_TAKEN'
  | 'SELLMATE_WAYBILL_TRACKING_VOIDED'
  | 'SELLMATE_WAYBILL_TRACKING_IN_WMS'
  | 'SELLMATE_WAYBILL_TRACKING_UNCHANGED'
  | 'SELLMATE_WAYBILL_SAME_ORDER'
  | 'SELLMATE_WAYBILL_ORDER_CANCELLED'
  | 'SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL';

/** 정정 대상과 바꿀 값에 대한, 트랜잭션 안에서 읽은 사실 */
export type SellmateWaybillCorrectionFacts = {
  target: { salesOrderId: string; carrier: CarrierCode; trackingNo: string; voided: boolean };
  /** 바꿀 번호(복구·옮기기는 대상 번호)를 가진 업로드 행 — 대상 행 자신은 뺀다. 합포장이면 다른 주문의 행도 있다 */
  sameTrackingRows: Array<{ salesOrderId: string; voided: boolean }>;
  /** 바꿀 번호가 살아 있거나 끝난 WMS 송장 번호인가 */
  trackingInWms: boolean;
  /** 결과 주문(옮기기는 받을 주문, 그 밖은 대상 주문) */
  resultOrder: { id: string; status: string; hasActiveWmsWaybill: boolean };
};

export type SellmateWaybillCorrectionInput = {
  kind: SellmateWaybillCorrectionKind;
  /** 교체할 새 번호(정규화된 값)·택배사. 교체만 쓴다 — 택배사만 잘못 적힌 경우도 교체다 */
  trackingNo: string | null;
  carrier: CarrierCode | null;
};

/** 정정을 받아들일지 판정한다. 받아들이면 null — 상태 전이는 매니저가 한다 */
export function judgeSellmateWaybillCorrection(
  input: SellmateWaybillCorrectionInput,
  facts: SellmateWaybillCorrectionFacts,
): SellmateWaybillCorrectionErrorCode | null {
  const { target, resultOrder } = facts;
  // 합포장 — 같은 번호가 다른 주문에 붙어 있어도 된다. 결과 주문에 같은 번호 행이 이미 있을 때만 막는다
  const onResultOrder = facts.sameTrackingRows.filter((row) => row.salesOrderId === resultOrder.id);
  const takenOnResultOrder = (): SellmateWaybillCorrectionErrorCode | null => {
    if (onResultOrder.some((row) => !row.voided)) return 'SELLMATE_WAYBILL_TRACKING_TAKEN';
    // 무효가 된 번호는 교체·옮기기로 되살리지 않는다 — 그 행을 복구한다
    if (onResultOrder.length > 0) return 'SELLMATE_WAYBILL_TRACKING_VOIDED';

    return null;
  };

  if (input.kind === 'restore') {
    if (!target.voided) return 'SELLMATE_WAYBILL_NOT_VOIDED';
    // 무효인 동안 같은 번호가 WMS 송장으로 나갔으면 되살리지 않는다 — 교체와 같은 번호 재사용 금지
    if (facts.trackingInWms) return 'SELLMATE_WAYBILL_TRACKING_IN_WMS';
    // 업로드 적용과 같은 대칭 — WMS 가 보내는 주문에 셀메이트 송장을 겹쳐 살리지 않는다
    if (resultOrder.hasActiveWmsWaybill) return 'SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL';
    return null;
  }

  if (target.voided) return 'SELLMATE_WAYBILL_ALREADY_VOIDED';
  if (input.kind === 'void') return null;

  if (input.kind === 'replace') {
    if (input.trackingNo === target.trackingNo && input.carrier === target.carrier) {
      return 'SELLMATE_WAYBILL_TRACKING_UNCHANGED';
    }
    const taken = takenOnResultOrder();
    if (taken) return taken;
    if (facts.trackingInWms) return 'SELLMATE_WAYBILL_TRACKING_IN_WMS';
    return null;
  }

  // reassign — 같은 번호를 다른 주문으로
  if (resultOrder.id === target.salesOrderId) return 'SELLMATE_WAYBILL_SAME_ORDER';
  // 취소 주문에 송장을 잇는 것은 실물 발송·회수 판정이 필요하다 — 관리자가 따로 판정한다
  if (resultOrder.status === 'cancelled') return 'SELLMATE_WAYBILL_ORDER_CANCELLED';
  if (resultOrder.hasActiveWmsWaybill) return 'SELLMATE_WAYBILL_ORDER_HAS_WMS_WAYBILL';
  return takenOnResultOrder();
}

export function normalizeTrackingNo(trackingNo: string): string {
  return trackingNo.replace(/[\s-]/g, '');
}

/** 요청 키 원문은 두지 않는다 */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** 같은 키로 다시 온 요청이 같은 정정인지 견줄 값. 정규화한 뒤의 값으로 만든다 */
export function correctionRequestHash(request: {
  kind: SellmateWaybillCorrectionKind;
  waybillId: string;
  trackingNo: string | null;
  carrier: CarrierCode | null;
  orderNo: string | null;
  reason: string;
}): string {
  return sha256(
    JSON.stringify([
      request.kind,
      request.waybillId,
      request.trackingNo,
      request.carrier,
      request.orderNo,
      request.reason,
    ]),
  );
}
