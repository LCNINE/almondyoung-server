import type { CarrierCode } from '../waybill/carrier/carrier-gateway.interface';
import { CARRIER_NAME_BY_CODE } from '../waybill/carrier/carrier-names';
import { isCarrierAccepted, type TrackingCheckFacts } from './carrier-tracking.judge';

/** 출고 한 번(dispatch attempt)과 그때 쓴 송장 */
export type ConsignmentDispatchFacts = {
  dispatchAttemptId: string;
  attemptNo: number;
  attemptStatus: 'dispatched' | 'recalled';
  shipmentId: string;
  shipmentStatus: string;
  carrier: CarrierCode;
  trackingNo: string;
  waybillStatus: string;
  dispatchedAt: Date;
  carrierAcceptedAt: Date | null;
  /** 택배사가 마지막으로 답한 시각. 아직 답을 받지 못했으면 null */
  carrierAnsweredAt: Date | null;
  check: Pick<TrackingCheckFacts, 'acceptedScanAt'> | null;
  /** 이 상자에 든 출고주문마다 화주(없으면 null)와 출고 모드 */
  orders: ConsignmentOrderFacts[];
};

export type ConsignmentOrderFacts = {
  ownerId: string | null;
  fulfillmentMode: string | null;
  /** 송장 라벨에 찍히는 주문번호. 없으면 null */
  labelOrderNo: string | null;
};

/**
 * current = 지금 업체에 알려도 되는 번호(출고가 살아 있고 그 송장이 used).
 * old = 되돌렸거나 송장이 무효라 지금 번호가 아니다.
 */
export type ConsignmentWaybillNumber = { state: 'current' } | { state: 'old'; reason: 'recalled' | 'waybill_not_used' };

export type ConsignmentWaybillRow = {
  dispatchAttemptId: string;
  attemptNo: number;
  shipmentId: string;
  shipmentStatus: string;
  carrier: CarrierCode;
  /** 업체·작업자가 읽는 택배사 이름 */
  carrierName: string;
  trackingNo: string;
  dispatchedAt: Date;
  number: ConsignmentWaybillNumber;
  /** scanned = 집하 스캔으로 택배사가 받은 것을 확인했다. unknown = 확인하지 못했다(접수됐다고 보지 않는다) */
  pickup: 'scanned' | 'unknown';
  /** 택배사가 마지막으로 답한 시각. null 이면 아직 택배사 답을 받지 못했다 — unknown 이 «물어봤는데 집하 없음»인지 «아직 모름»인지 가른다 */
  carrierAnsweredAt: Date | null;
};

/** 판정하지 않은 상자. 다른 화주 식별자는 싣지 않는다 — 사유만 남긴다 */
export type ConsignmentMixedShipment = {
  shipmentId: string;
  /** mixed_holder = 다른 화주(또는 화주 없는) 출고주문이 섞임, mixed_mode = 같은 화주인데 3pl 이 아닌 출고주문이 섞임 */
  reason: 'mixed_holder' | 'mixed_mode';
};

/**
 * no_current_number = 업체에 알릴 현재 번호가 없다.
 * number_changed = 옛 번호가 있는데 현재 번호가 하나 있다 — 옛 번호를 이미 알렸다면 정정해야 한다(알렸는지는 아직 기록하지 않는다).
 * multiple_current_numbers = 현재 번호가 둘 이상이라 어느 번호를 알릴지 정할 수 없다.
 * 옛 번호의 택배사 접수가 취소됐는지는 판정하지 않는다.
 */
export type ConsignmentShipmentAttention = 'no_current_number' | 'number_changed' | 'multiple_current_numbers';

/** 상자 하나의 업무 판정 — 화면(관리자·물류앱)은 이것을 그대로 보이고 다시 계산하지 않는다 */
export type ConsignmentShipmentSummary = {
  shipmentId: string;
  /** 이 상자의 송장 라벨에 찍히는 주문번호(라벨과 같은 순서) */
  orderNos: string[];
  /** 업체에 알릴 번호를 낸 출고. 하나로 정해지지 않으면 null 이고, 그 상자는 전달 목록에 넣지 않는다 */
  handoverDispatchAttemptId: string | null;
  attention: ConsignmentShipmentAttention | null;
};

export type ConsignmentWaybillJudgement = {
  rows: ConsignmentWaybillRow[];
  /** 판정한 상자마다 한 줄, 페이지 순서. rows 의 shipmentId 로 잇는다 */
  shipments: ConsignmentShipmentSummary[];
  /** 다른 화주(또는 화주 없는 출고주문)가 섞인 상자. rows 에 싣지 않고 따로 드러낸다 */
  mixed: ConsignmentMixedShipment[];
};

export function numberOf(
  facts: Pick<ConsignmentDispatchFacts, 'attemptStatus' | 'waybillStatus'>,
): ConsignmentWaybillNumber {
  if (facts.attemptStatus === 'recalled') return { state: 'old', reason: 'recalled' };
  if (facts.waybillStatus !== 'used') return { state: 'old', reason: 'waybill_not_used' };
  return { state: 'current' };
}

/** 상자의 출고주문이 전부 이 화주의 3pl 이어야 판정한다. 하나라도 아니면 사유를 준다 */
export function mixReasonOf(
  holderId: string,
  orders: ConsignmentOrderFacts[],
): ConsignmentMixedShipment['reason'] | null {
  if (orders.length === 0 || orders.some((o) => o.ownerId !== holderId)) return 'mixed_holder';
  if (orders.some((o) => o.fulfillmentMode !== '3pl')) return 'mixed_mode';
  return null;
}

/** 라벨과 같은 순서를 지킨다 — 정렬하면 라벨의 «첫 주문 외 N건»과 첫 번호가 달라진다 */
export function labelOrderNosOf(orders: ConsignmentOrderFacts[]): string[] {
  return [...new Set(orders.flatMap((o) => (o.labelOrderNo ? [o.labelOrderNo] : [])))];
}

/** 상자 한 개의 출고 줄들로 어느 번호를 알릴지와 주의 사항을 정한다 */
export function shipmentSummaryOf(
  shipmentId: string,
  orderNos: string[],
  rows: Pick<ConsignmentWaybillRow, 'dispatchAttemptId' | 'number'>[],
): ConsignmentShipmentSummary {
  const current = rows.filter((r) => r.number.state === 'current');
  const hasOld = rows.some((r) => r.number.state === 'old');
  if (current.length === 0) {
    return { shipmentId, orderNos, handoverDispatchAttemptId: null, attention: 'no_current_number' };
  }
  if (current.length > 1) {
    return { shipmentId, orderNos, handoverDispatchAttemptId: null, attention: 'multiple_current_numbers' };
  }
  return {
    shipmentId,
    orderNos,
    handoverDispatchAttemptId: current[0].dispatchAttemptId,
    attention: hasOld ? 'number_changed' : null,
  };
}

/** 한 화주의 출고 송장을 현재/옛 번호와 집하 확인 여부로 가른다. 화주가 섞인 상자는 판정하지 않고 드러낸다. */
export function judgeConsignmentWaybills(
  holderId: string,
  facts: ConsignmentDispatchFacts[],
): ConsignmentWaybillJudgement {
  const rows: ConsignmentWaybillRow[] = [];
  const orderNosOf = new Map<string, string[]>();
  const mixed = new Map<string, ConsignmentMixedShipment>();
  for (const fact of facts) {
    const reason = mixReasonOf(holderId, fact.orders);
    if (reason) {
      mixed.set(fact.shipmentId, { shipmentId: fact.shipmentId, reason });
      continue;
    }
    if (!orderNosOf.has(fact.shipmentId)) orderNosOf.set(fact.shipmentId, labelOrderNosOf(fact.orders));
    rows.push({
      dispatchAttemptId: fact.dispatchAttemptId,
      attemptNo: fact.attemptNo,
      shipmentId: fact.shipmentId,
      shipmentStatus: fact.shipmentStatus,
      carrier: fact.carrier,
      carrierName: CARRIER_NAME_BY_CODE[fact.carrier],
      trackingNo: fact.trackingNo,
      dispatchedAt: fact.dispatchedAt,
      number: numberOf(fact),
      pickup: isCarrierAccepted(fact.carrierAcceptedAt, fact.check) ? 'scanned' : 'unknown',
      carrierAnsweredAt: fact.carrierAnsweredAt,
    });
  }
  const shipments = [...orderNosOf].map(([shipmentId, orderNos]) =>
    shipmentSummaryOf(
      shipmentId,
      orderNos,
      rows.filter((r) => r.shipmentId === shipmentId),
    ),
  );
  return { rows, shipments, mixed: [...mixed.values()] };
}
