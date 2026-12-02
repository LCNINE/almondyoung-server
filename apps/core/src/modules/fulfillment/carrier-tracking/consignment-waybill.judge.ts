import { isCarrierAccepted, type TrackingCheckFacts } from './carrier-tracking.judge';

/** 출고 한 번(dispatch attempt)과 그때 쓴 송장 */
export type ConsignmentDispatchFacts = {
  dispatchAttemptId: string;
  attemptNo: number;
  attemptStatus: 'dispatched' | 'recalled';
  shipmentId: string;
  shipmentStatus: string;
  carrier: string;
  trackingNo: string;
  waybillStatus: string;
  dispatchedAt: Date;
  carrierAcceptedAt: Date | null;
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
  carrier: string;
  trackingNo: string;
  dispatchedAt: Date;
  /** 이 상자의 송장 라벨에 찍히는 주문번호 — 업체가 받은 번호와 맞춰 볼 때 쓴다 */
  orderNos: string[];
  number: ConsignmentWaybillNumber;
  /** scanned = 집하 스캔으로 택배사가 받은 것을 확인했다. unknown = 확인하지 못했다(접수됐다고 보지 않는다) */
  pickup: 'scanned' | 'unknown';
};

/** 판정하지 않은 상자. 다른 화주 식별자는 싣지 않는다 — 사유만 남긴다 */
export type ConsignmentMixedShipment = {
  shipmentId: string;
  /** mixed_holder = 다른 화주(또는 화주 없는) 출고주문이 섞임, mixed_mode = 같은 화주인데 3pl 이 아닌 출고주문이 섞임 */
  reason: 'mixed_holder' | 'mixed_mode';
};

export type ConsignmentWaybillJudgement = {
  rows: ConsignmentWaybillRow[];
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

/** 한 화주의 출고 송장을 현재/옛 번호와 집하 확인 여부로 가른다. 화주가 섞인 상자는 판정하지 않고 드러낸다. */
export function judgeConsignmentWaybills(
  holderId: string,
  facts: ConsignmentDispatchFacts[],
): ConsignmentWaybillJudgement {
  const rows: ConsignmentWaybillRow[] = [];
  const mixed = new Map<string, ConsignmentMixedShipment>();
  for (const fact of facts) {
    const reason = mixReasonOf(holderId, fact.orders);
    if (reason) {
      mixed.set(fact.shipmentId, { shipmentId: fact.shipmentId, reason });
      continue;
    }
    rows.push({
      dispatchAttemptId: fact.dispatchAttemptId,
      attemptNo: fact.attemptNo,
      shipmentId: fact.shipmentId,
      shipmentStatus: fact.shipmentStatus,
      carrier: fact.carrier,
      trackingNo: fact.trackingNo,
      dispatchedAt: fact.dispatchedAt,
      orderNos: labelOrderNosOf(fact.orders),
      number: numberOf(fact),
      pickup: isCarrierAccepted(fact.carrierAcceptedAt, fact.check) ? 'scanned' : 'unknown',
    });
  }
  return { rows, mixed: [...mixed.values()] };
}
