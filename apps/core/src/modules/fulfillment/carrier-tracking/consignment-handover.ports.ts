import type { DbTx } from '../../inventory/schema/inventory.schema';
import type {
  ConsignmentHandoverFact,
  ConsignmentHandoverRecord,
  ConsignmentHandoverViewFacts,
} from './consignment-handover.judge';

/** 전달 기록 저장소. 한 번의 기록 명령으로 남긴 줄은 그 명령에 묶인다 */
export interface ConsignmentHandoverStore {
  insert(tx: DbTx, commandRequestId: string, rows: ConsignmentHandoverFact[]): Promise<{ id: string }[]>;
  /** 이 상자들의 기록과 이 주문들의 기록. 알린 시각, 기록 순으로 준다 */
  listFor(tx: DbTx, scope: { shipmentIds: string[]; salesOrderIds: string[] }): Promise<ConsignmentHandoverFact[]>;
  /**
   * 이 출고 번호들을 앞서 알린 기록 — (출고, 기록자)마다 가장 늦은 한 줄. 같은 사람이 몇 번 남겼든 늘지 않는다.
   * 알린 시각, 기록 순으로 준다. 판매주문 묶음은 싣지 않는다
   */
  previousFor(tx: DbTx, dispatchAttemptIds: string[]): Promise<ConsignmentHandoverRecord[]>;
}

/**
 * 조회 화면용 전달 기록 — 쓰기·멱등 판단은 ConsignmentHandoverStore 가 한다. 읽는 양은 기록 수가 아니라
 * 페이지 상자 수와 그 상자의 출고 수로 정해진다.
 */
export interface ConsignmentHandoverViews {
  /** pages = 페이지 상자마다 든 판매주문. 같은 주문 기록은 이 화주의 순수 상자 것만 상한 안에 센다 */
  forPage(tx: DbTx, holderId: string, pages: ReadonlyMap<string, string[]>): Promise<ConsignmentHandoverViewFacts>;
}

/** 기록하려는 출고의 상자를 잠그고 지금 판정을 다시 낸다 */
export type ConsignmentHandoverTarget = {
  shipmentId: string;
  handoverDispatchAttemptId: string | null;
  /** handoverDispatchAttemptId 출고의 송장번호. 알릴 번호가 없으면 null */
  trackingNo: string | null;
  salesOrderIds: string[];
  /** 상자 판정의 주의 표시 — no_current_number 면 지금 알릴 번호가 없다 */
  attention: 'no_current_number' | 'number_changed' | 'multiple_current_numbers' | null;
};

export interface ConsignmentHandoverTargets {
  lockAndJudge(tx: DbTx, holderId: string, dispatchAttemptIds: string[]): Promise<ConsignmentHandoverTarget[]>;
  /** 상자로 잠그고 판정한다 — 이 화주로 판정되지 않는 상자(다른 화주·섞인 상자)는 나오지 않는다 */
  lockAndJudgeShipments(tx: DbTx, holderId: string, shipmentIds: string[]): Promise<ConsignmentHandoverTarget[]>;
}

export const CONSIGNMENT_HANDOVER_STORE = Symbol('CONSIGNMENT_HANDOVER_STORE');
export const CONSIGNMENT_HANDOVER_TARGETS = Symbol('CONSIGNMENT_HANDOVER_TARGETS');
export const CONSIGNMENT_HANDOVER_VIEWS = Symbol('CONSIGNMENT_HANDOVER_VIEWS');
