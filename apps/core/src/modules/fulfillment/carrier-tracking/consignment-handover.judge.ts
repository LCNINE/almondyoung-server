import type { ConsignmentShipmentSummary } from './consignment-waybill.judge';

/** 업체에 번호를 알렸다는 기록 한 줄. 알린 내용 원문·받는 사람은 남기지 않는다 */
export type ConsignmentHandoverFact = {
  dispatchAttemptId: string;
  shipmentId: string;
  /** 그 번호로 알린 판매주문 — 상자가 새 상자로 대체돼도 같은 주문의 기록을 찾는다 */
  salesOrderIds: string[];
  /** 알린 송장번호 — 그 뒤 출고가 바뀌어도 무엇을 알렸는지 남는다 */
  trackingNo: string;
  handedOverAt: Date;
  recordedBy: string;
};

/**
 * undetermined = 알릴 번호가 하나로 정해지지 않아 전달 여부를 따지지 않는다.
 * not_handed = 이 상자 번호를 알린 기록이 없다.
 * handed = 지금 알릴 번호를 알린 기록이 있다.
 * correction_needed = 이 상자의 옛 번호만 알렸다 — 지금 번호로 정정해야 한다. 옛 번호의 택배사 접수가 취소됐는지는 말하지 않는다.
 */
export type ConsignmentHandoverState =
  | { state: 'undetermined' }
  | { state: 'not_handed' }
  | { state: 'handed'; last: ConsignmentHandoverFact }
  | { state: 'correction_needed'; lastOld: ConsignmentHandoverFact };

/**
 * 같은 주문을 다른 상자 번호로 알린 기록. 정정인지(상자가 대체됨) 추가 전달인지(주문이 두 상자로 나뉨)는
 * 정하지 않는다 — 사실만 싣는다.
 */
export type ConsignmentSameOrderHandover = {
  shipmentId: string;
  trackingNo: string;
  handedOverAt: Date;
  /** 그 번호가 지금도 어느 상자의 알릴 번호인가 */
  numberNowValid: boolean;
};

/** 같은 번호를 두 사람이 알려도 기록이 둘일 뿐 판정은 같다 — 가장 늦은 기록을 보인다. 같은 시각이면 먼저 받은 것 */
function latest(facts: ConsignmentHandoverFact[]): ConsignmentHandoverFact | null {
  return facts.reduce<ConsignmentHandoverFact | null>(
    (acc, f) => (acc === null || f.handedOverAt > acc.handedOverAt ? f : acc),
    null,
  );
}

/** 상자 판정과 그 상자 출고들의 전달 기록으로 전달 상태를 정한다 */
export function handoverStateOf(
  summary: Pick<ConsignmentShipmentSummary, 'shipmentId' | 'handoverDispatchAttemptId'>,
  handovers: ConsignmentHandoverFact[],
): ConsignmentHandoverState {
  const target = summary.handoverDispatchAttemptId;
  if (target === null) return { state: 'undetermined' };
  const own = handovers.filter((h) => h.shipmentId === summary.shipmentId);
  const toTarget = latest(own.filter((h) => h.dispatchAttemptId === target));
  if (toTarget) return { state: 'handed', last: toTarget };
  const toOld = latest(own.filter((h) => h.dispatchAttemptId !== target));
  if (toOld) return { state: 'correction_needed', lastOld: toOld };
  return { state: 'not_handed' };
}

/** 이 상자 주문을 다른 상자 번호로 알린 기록. validAttemptIds 는 지금 알릴 번호를 낸 출고들이다 */
export function sameOrderHandoversOf(
  shipmentId: string,
  salesOrderIds: string[],
  handovers: ConsignmentHandoverFact[],
  validAttemptIds: ReadonlySet<string>,
): ConsignmentSameOrderHandover[] {
  const orders = new Set(salesOrderIds);
  return handovers
    .filter((h) => h.shipmentId !== shipmentId && h.salesOrderIds.some((id) => orders.has(id)))
    .map((h) => ({
      shipmentId: h.shipmentId,
      trackingNo: h.trackingNo,
      handedOverAt: h.handedOverAt,
      numberNowValid: validAttemptIds.has(h.dispatchAttemptId),
    }));
}

/** 기록하려는 출고 중 지금 그 상자의 알릴 번호가 아닌 것 — 화면이 옛 목록을 들고 있었다 */
export function staleAttemptIdsOf(
  requested: string[],
  summaries: Pick<ConsignmentShipmentSummary, 'handoverDispatchAttemptId'>[],
): string[] {
  const valid = new Set(summaries.flatMap((s) => (s.handoverDispatchAttemptId ? [s.handoverDispatchAttemptId] : [])));
  return [...new Set(requested)].filter((id) => !valid.has(id));
}

/** 응답에 싣는 기록 한 줄 — 어느 출고 번호를 언제 누가 알렸는지만. 상자·주문 묶음은 상자 줄이 이미 말한다 */
export type ConsignmentHandoverRecordView = Pick<
  ConsignmentHandoverFact,
  'dispatchAttemptId' | 'trackingNo' | 'handedOverAt' | 'recordedBy'
>;

export type ConsignmentHandoverStateView =
  | { state: 'undetermined' }
  | { state: 'not_handed' }
  | { state: 'handed'; last: ConsignmentHandoverRecordView }
  | { state: 'correction_needed'; lastOld: ConsignmentHandoverRecordView };

/** 조회 화면이 받는 상자 한 줄 — 번호 판정에 전달 상태와 같은 주문의 다른 상자 기록을 붙인다 */
export type ConsignmentShipmentHandoverView = ConsignmentShipmentSummary & {
  handover: ConsignmentHandoverStateView;
  sameOrderHandovers: ConsignmentSameOrderHandover[];
};

function recordView(f: ConsignmentHandoverFact): ConsignmentHandoverRecordView {
  return {
    dispatchAttemptId: f.dispatchAttemptId,
    trackingNo: f.trackingNo,
    handedOverAt: f.handedOverAt,
    recordedBy: f.recordedBy,
  };
}

function stateView(s: ConsignmentHandoverState): ConsignmentHandoverStateView {
  if (s.state === 'handed') return { state: 'handed', last: recordView(s.last) };
  if (s.state === 'correction_needed') return { state: 'correction_needed', lastOld: recordView(s.lastOld) };
  return s;
}

/**
 * 상자 판정마다 전달 상태를 붙인다. validAttemptIds 는 페이지 밖 상자까지 포함한 «지금 알릴 번호를 낸 출고»다 —
 * 같은 주문의 다른 상자가 페이지 밖에 있어도 그 번호가 지금 유효한지 말할 수 있어야 한다.
 */
export function withHandovers(
  summaries: ConsignmentShipmentSummary[],
  salesOrderIdsOf: ReadonlyMap<string, string[]>,
  handovers: ConsignmentHandoverFact[],
  validAttemptIds: ReadonlySet<string>,
): ConsignmentShipmentHandoverView[] {
  return summaries.map((summary) => ({
    ...summary,
    handover: stateView(handoverStateOf(summary, handovers)),
    sameOrderHandovers: sameOrderHandoversOf(
      summary.shipmentId,
      salesOrderIdsOf.get(summary.shipmentId) ?? [],
      handovers,
      validAttemptIds,
    ),
  }));
}
