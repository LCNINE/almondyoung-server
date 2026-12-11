import { HyosungCashReceipt } from '../../cms/cms-api.client';
import { CashReceipt } from '../../types';
import { cancelMarkerOf } from './hyosung-receipt-values';

export type HyosungAuditReason = 'STATUS_MISMATCH' | 'ONLY_AT_HYOSUNG' | 'AMOUNT_MISMATCH';

export type HyosungAuditFinding = {
  receiptId: string | null;
  providerReceiptId: string;
  reason: HyosungAuditReason;
};

const HYOSUNG_ISSUED = '발급 완료';
const HYOSUNG_CANCELED = '취소 완료';

function statusMatches(ours: CashReceipt['status'], theirs: string | undefined): boolean {
  if (ours === 'ISSUED') return theirs === HYOSUNG_ISSUED;
  if (ours === 'CANCELED') return theirs === HYOSUNG_CANCELED;

  return theirs !== HYOSUNG_ISSUED && theirs !== HYOSUNG_CANCELED;
}

/** 10분 크론이 맞추는 중이라 견주지 않는 행 — 결과 모름과 보내는 중인 취소 */
export function settlingElsewhere(row: CashReceipt): boolean {
  return row.status === 'PENDING' || cancelMarkerOf(row.requestPayload) !== null;
}

/** 이번 대사가 판정하지 못한 효성 ID — 이 ID 의 열린 발견은 닫지 않는다 */
export function uncheckedIds(
  ours: CashReceipt[],
  theirs: HyosungCashReceipt[],
  targets: Map<string, number>,
): Set<string> {
  const byProviderId = new Map(ours.map((row) => [row.providerReceiptId, row]));
  const unchecked = new Set<string>();

  for (const hyosung of theirs) {
    const row = byProviderId.get(hyosung.cashReceiptId);
    if (!row) continue;

    const live = row.status === 'ISSUED' && hyosung.status === HYOSUNG_ISSUED;
    const amountUnknown = live && (hyosung.totalAmount === undefined || !targets.has(row.chargeId));
    if (settlingElsewhere(row) || amountUnknown) unchecked.add(hyosung.cashReceiptId);
  }

  return unchecked;
}

/** 효성 기간 조회를 우리 효성 행과 견준다. targets 는 charge 별 목표 금액이고, 효성 ID 마다 발견은 하나다(상태가 금액보다 앞). */
export function auditReceipts(
  ours: CashReceipt[],
  theirs: HyosungCashReceipt[],
  targets: Map<string, number>,
): HyosungAuditFinding[] {
  const byProviderId = new Map(ours.map((row) => [row.providerReceiptId, row]));
  const findings = new Map<string, HyosungAuditFinding>();
  const add = (finding: HyosungAuditFinding) => {
    const existing = findings.get(finding.providerReceiptId);
    if (existing?.reason === 'STATUS_MISMATCH') return;

    findings.set(finding.providerReceiptId, finding);
  };

  for (const hyosung of theirs) {
    const providerReceiptId = hyosung.cashReceiptId;
    const row = byProviderId.get(providerReceiptId);
    if (!row) {
      // 효성에서 취소된 영수증은 살아 있는 것이 아니라 맞출 것이 없다
      if (hyosung.status !== HYOSUNG_CANCELED) add({ receiptId: null, providerReceiptId, reason: 'ONLY_AT_HYOSUNG' });
      continue;
    }

    if (settlingElsewhere(row)) continue;

    if (!statusMatches(row.status, hyosung.status)) {
      add({ receiptId: row.id, providerReceiptId, reason: 'STATUS_MISMATCH' });
      continue;
    }

    if (row.status !== 'ISSUED') continue;

    const target = targets.get(row.chargeId);
    const amountDiffers = hyosung.totalAmount !== undefined && hyosung.totalAmount !== row.amount;
    if (amountDiffers || (target !== undefined && target !== row.amount)) {
      add({ receiptId: row.id, providerReceiptId, reason: 'AMOUNT_MISMATCH' });
    }
  }

  return [...findings.values()];
}
