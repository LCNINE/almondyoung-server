import type { ConsignmentShipmentSummary } from './consignment-waybill.judge';

/** 업체에 알린 수단. 받는 사람·보낸 내용은 남기지 않는다 */
export const CONSIGNMENT_HANDOVER_METHODS = ['excel', 'messenger', 'email', 'phone', 'other'] as const;
export type ConsignmentHandoverMethod = (typeof CONSIGNMENT_HANDOVER_METHODS)[number];

/** handover = 이 번호를 알렸다, revoke = 알렸던 이 번호가 지금은 무효라고 알렸다(택배사 접수 취소와는 별개) */
export type ConsignmentHandoverKind = 'handover' | 'revoke';

/** 업체에 번호를 알렸거나 그 번호가 무효라고 알렸다는 기록 한 줄. 알린 내용 원문·받는 사람은 남기지 않는다 */
export type ConsignmentHandoverFact = {
  dispatchAttemptId: string;
  shipmentId: string;
  /** 그 번호로 알린 판매주문 — 상자가 새 상자로 대체돼도 같은 주문의 기록을 찾는다 */
  salesOrderIds: string[];
  /** 알린 송장번호 — 그 뒤 출고가 바뀌어도 무엇을 알렸는지 남는다 */
  trackingNo: string;
  handedOverAt: Date;
  recordedBy: string;
  method: ConsignmentHandoverMethod;
  kind: ConsignmentHandoverKind;
};

/**
 * undetermined = 알릴 번호가 하나로 정해지지 않아 전달 여부를 따지지 않는다.
 * handed_number_invalid = 되돌리거나 송장이 무효라 지금 알릴 번호가 없는데, 이 상자 번호를 알린 기록이 있다 — 업체가 쥔 번호가
 *   지금은 무효다. 정정을 어떻게 끝낼지는 정하지 않고, 옛 번호의 택배사 접수가 취소됐는지도 말하지 않는다.
 * not_handed = 이 상자 번호를 알린 기록이 없다.
 * handed = 지금 알릴 번호를 알린 기록이 있다.
 * correction_needed = 이 상자의 옛 번호만 알렸다 — 지금 번호로 정정해야 한다. 옛 번호의 택배사 접수가 취소됐는지는 말하지 않는다.
 * revoked = 지금 알릴 번호가 없고, 알렸던 번호마다 무효라고 알렸다. 택배사 접수 취소 여부는 말하지 않는다.
 * 무효를 알린 번호는 다시 출고한 뒤에도 정정 대상으로 세지 않는다 — 업체는 이미 그 번호를 버렸다.
 */
export type ConsignmentHandoverState<T = ConsignmentHandoverFact> =
  | { state: 'undetermined' }
  | { state: 'handed_number_invalid'; lastOld: T }
  | { state: 'not_handed' }
  | { state: 'handed'; last: T }
  | { state: 'correction_needed'; lastOld: T }
  | { state: 'revoked'; last: T };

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

/** 전달 상태 판정에 쓰는 기록 — 판매주문 묶음은 보지 않는다 */
export type ConsignmentHandoverRecord = Omit<ConsignmentHandoverFact, 'salesOrderIds'>;

/** 같은 번호를 두 사람이 알려도 기록이 둘일 뿐 판정은 같다 — 가장 늦은 기록을 보인다. 같은 시각이면 먼저 받은 것 */
function latest<T extends ConsignmentHandoverRecord>(facts: T[]): T | null {
  return facts.reduce<T | null>((acc, f) => (acc === null || f.handedOverAt > acc.handedOverAt ? f : acc), null);
}

/** 출고(번호)마다 가장 늦은 기록. 같은 시각이면 무효 알림이 뒤다 — 무효 알림은 그 번호를 알린 다음에만 남는다 */
function latestPerAttempt<T extends ConsignmentHandoverRecord>(facts: T[]): T[] {
  const out = new Map<string, T>();
  for (const f of facts) {
    const prev = out.get(f.dispatchAttemptId);
    const later =
      prev === undefined ||
      f.handedOverAt > prev.handedOverAt ||
      (f.handedOverAt.getTime() === prev.handedOverAt.getTime() && f.kind === 'revoke' && prev.kind !== 'revoke');
    if (later) out.set(f.dispatchAttemptId, f);
  }
  return [...out.values()];
}

/** 알렸는데 아직 무효를 알리지 않은 번호의 마지막 기록 — 출고마다 하나 */
export function openHandoversOf<T extends ConsignmentHandoverRecord>(facts: T[]): T[] {
  return latestPerAttempt(facts).filter((f) => f.kind === 'handover');
}

/**
 * 상자 판정과 그 상자 출고들의 전달 기록으로 전달 상태를 정한다.
 * 기록은 전부여도, (상자, 출고)마다 가장 늦은 것만이어도 결과가 같다 — 입력은 알린 시각, 기록 순이어야 한다.
 */
export function handoverStateOf<T extends ConsignmentHandoverRecord>(
  summary: Pick<ConsignmentShipmentSummary, 'shipmentId' | 'handoverDispatchAttemptId' | 'attention'>,
  handovers: T[],
): ConsignmentHandoverState<T> {
  const target = summary.handoverDispatchAttemptId;
  const own = handovers.filter((h) => h.shipmentId === summary.shipmentId);
  const open = openHandoversOf(own);
  if (target === null) {
    // 지금 번호가 하나도 없으면 이 상자의 기록은 전부 무효가 된 번호다. 지금 번호가 둘 이상이면 어느 쪽인지 정하지 않는다
    if (summary.attention !== 'no_current_number') return { state: 'undetermined' };
    const lastOld = latest(open);
    if (lastOld) return { state: 'handed_number_invalid', lastOld };
    const lastRevoke = latest(latestPerAttempt(own).filter((h) => h.kind === 'revoke'));
    return lastRevoke ? { state: 'revoked', last: lastRevoke } : { state: 'undetermined' };
  }
  const toTarget = latest(own.filter((h) => h.dispatchAttemptId === target && h.kind === 'handover'));
  if (toTarget) return { state: 'handed', last: toTarget };
  const toOld = latest(open.filter((h) => h.dispatchAttemptId !== target));
  if (toOld) return { state: 'correction_needed', lastOld: toOld };
  return { state: 'not_handed' };
}

/** 기록하려는 출고 중 지금 그 상자의 알릴 번호가 아닌 것 — 화면이 옛 목록을 들고 있었다 */
export function staleAttemptIdsOf(
  requested: string[],
  summaries: Pick<ConsignmentShipmentSummary, 'handoverDispatchAttemptId'>[],
): string[] {
  const valid = new Set(summaries.flatMap((s) => (s.handoverDispatchAttemptId ? [s.handoverDispatchAttemptId] : [])));
  return [...new Set(requested)].filter((id) => !valid.has(id));
}

/** 같은 주문을 다른 상자 번호로 알린 기록 한 줄 — (다른 상자, 출고)마다 가장 늦은 것 */
export type ConsignmentSameOrderRecord = Pick<
  ConsignmentHandoverFact,
  'shipmentId' | 'dispatchAttemptId' | 'trackingNo' | 'handedOverAt'
>;

/** 조회 화면에 싣는 같은 주문 기록의 상자당 상한 */
export const SAME_ORDER_HANDOVER_LIMIT = 10;

/**
 * 상자 하나의 같은 주문 기록. records 는 가장 늦은 SAME_ORDER_HANDOVER_LIMIT 건까지, 알린 시각 순.
 * truncated = 그보다 더 있다 — 화면은 «더 있음»을 보여야 한다(조용히 자르지 않는다)
 */
export type ConsignmentSameOrderSlice = { records: ConsignmentSameOrderRecord[]; truncated: boolean };

/** 조회 전용 기록 묶음 — 상자 자신은 (상자, 출고)마다 가장 늦은 기록, 같은 주문은 상자마다 상한까지 */
export type ConsignmentHandoverViewFacts = {
  own: ConsignmentHandoverRecord[];
  sameOrder: ReadonlyMap<string, ConsignmentSameOrderSlice>;
};

/** 응답에 싣는 기록 한 줄 — 어느 출고 번호를 언제 누가 알렸는지만. 상자·주문 묶음은 상자 줄이 이미 말한다 */
export type ConsignmentHandoverRecordView = Pick<
  ConsignmentHandoverFact,
  'dispatchAttemptId' | 'trackingNo' | 'handedOverAt' | 'recordedBy' | 'method' | 'kind'
>;

export type ConsignmentHandoverStateView =
  | { state: 'undetermined' }
  | { state: 'handed_number_invalid'; lastOld: ConsignmentHandoverRecordView }
  | { state: 'not_handed' }
  | { state: 'handed'; last: ConsignmentHandoverRecordView }
  | { state: 'correction_needed'; lastOld: ConsignmentHandoverRecordView }
  | { state: 'revoked'; last: ConsignmentHandoverRecordView };

/** 조회 화면이 받는 상자 한 줄 — 번호 판정에 전달 상태와 같은 주문의 다른 상자 기록을 붙인다 */
export type ConsignmentShipmentHandoverView = ConsignmentShipmentSummary & {
  handover: ConsignmentHandoverStateView;
  sameOrderHandovers: ConsignmentSameOrderHandover[];
  /** 같은 주문 기록이 상한보다 많아 가장 늦은 것만 실었다 */
  sameOrderHandoversTruncated: boolean;
};

function recordView(f: ConsignmentHandoverRecord): ConsignmentHandoverRecordView {
  return {
    dispatchAttemptId: f.dispatchAttemptId,
    trackingNo: f.trackingNo,
    handedOverAt: f.handedOverAt,
    recordedBy: f.recordedBy,
    method: f.method,
    kind: f.kind,
  };
}

function stateView(s: ConsignmentHandoverState<ConsignmentHandoverRecord>): ConsignmentHandoverStateView {
  if (s.state === 'handed') return { state: 'handed', last: recordView(s.last) };
  if (s.state === 'correction_needed') return { state: 'correction_needed', lastOld: recordView(s.lastOld) };
  if (s.state === 'handed_number_invalid') return { state: 'handed_number_invalid', lastOld: recordView(s.lastOld) };
  if (s.state === 'revoked') return { state: 'revoked', last: recordView(s.last) };
  return s;
}

/**
 * 상자 판정마다 전달 상태를 붙인다.
 * validAttemptIds = 페이지 밖 상자까지 포함한 «지금 알릴 번호를 낸 출고» — 다른 상자 번호가 지금 유효한지 정한다.
 * ourShipmentIds = 이 화주로 판정된 상자 — 상한은 읽을 때 이미 이 화주 순수 상자에만 걸었다. 여기서는 재판정에서 빠진 상자를
 * 한 번 더 막는 방어일 뿐이고, truncated 는 받은 그대로 둔다.
 */
export function withHandovers(
  summaries: ConsignmentShipmentSummary[],
  facts: ConsignmentHandoverViewFacts,
  validAttemptIds: ReadonlySet<string>,
  ourShipmentIds: ReadonlySet<string>,
): ConsignmentShipmentHandoverView[] {
  return summaries.map((summary) => {
    const slice = facts.sameOrder.get(summary.shipmentId) ?? { records: [], truncated: false };
    return {
      ...summary,
      handover: stateView(handoverStateOf(summary, facts.own)),
      sameOrderHandovers: slice.records
        .filter((r) => r.shipmentId !== summary.shipmentId && ourShipmentIds.has(r.shipmentId))
        .map((r) => ({
          shipmentId: r.shipmentId,
          trackingNo: r.trackingNo,
          handedOverAt: r.handedOverAt,
          numberNowValid: validAttemptIds.has(r.dispatchAttemptId),
        })),
      sameOrderHandoversTruncated: slice.truncated,
    };
  });
}
