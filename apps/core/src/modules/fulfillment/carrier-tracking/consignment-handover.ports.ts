import type { DbTx } from '../../inventory/schema/inventory.schema';
import type { ConsignmentHandoverFact } from './consignment-handover.judge';

/**
 * 전달 기록 저장소. 표는 아직 없다 — 재고 보류 마이그가 먼저 들어간 뒤 만든다.
 * 그때 이 포트를 drizzle 저장소로 구현하고 모듈에 등록한다.
 */
export interface ConsignmentHandoverStore {
  insert(tx: DbTx, rows: ConsignmentHandoverFact[]): Promise<{ id: string }[]>;
  /** 이 상자들의 기록과 이 주문들의 기록. 알린 시각, 기록 순으로 준다 */
  listFor(tx: DbTx, scope: { shipmentIds: string[]; salesOrderIds: string[] }): Promise<ConsignmentHandoverFact[]>;
}

/** 기록하려는 출고의 상자를 잠그고 지금 판정을 다시 낸다 */
export type ConsignmentHandoverTarget = {
  shipmentId: string;
  handoverDispatchAttemptId: string | null;
  /** handoverDispatchAttemptId 출고의 송장번호. 알릴 번호가 없으면 null */
  trackingNo: string | null;
  salesOrderIds: string[];
};

export interface ConsignmentHandoverTargets {
  lockAndJudge(tx: DbTx, holderId: string, dispatchAttemptIds: string[]): Promise<ConsignmentHandoverTarget[]>;
}

export const CONSIGNMENT_HANDOVER_STORE = Symbol('CONSIGNMENT_HANDOVER_STORE');
export const CONSIGNMENT_HANDOVER_TARGETS = Symbol('CONSIGNMENT_HANDOVER_TARGETS');
