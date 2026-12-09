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

/**
 * 효성 기간 조회 결과를 우리 효성 행과 견준다. targets 는 살아 있는 영수증 charge 별 목표 금액(출금액 − 성공한 환불)이고 없으면 금액은 보지 않는다.
 * 결과 모름(PENDING)과 보내는 중인 취소(표식)는 10분 크론이 맞추는 중이라 보지 않는다.
 */
export function auditReceipts(
  ours: CashReceipt[],
  theirs: HyosungCashReceipt[],
  targets: Map<string, number>,
): HyosungAuditFinding[] {
  const byProviderId = new Map(ours.map((row) => [row.providerReceiptId, row]));
  const findings: HyosungAuditFinding[] = [];

  for (const hyosung of theirs) {
    const providerReceiptId = hyosung.cashReceiptId;
    const row = byProviderId.get(providerReceiptId);
    if (!row) {
      findings.push({ receiptId: null, providerReceiptId, reason: 'ONLY_AT_HYOSUNG' });
      continue;
    }

    if (row.status === 'PENDING' || cancelMarkerOf(row.requestPayload)) continue;

    if (!statusMatches(row.status, hyosung.status)) {
      findings.push({ receiptId: row.id, providerReceiptId, reason: 'STATUS_MISMATCH' });
      continue;
    }

    if (row.status !== 'ISSUED') continue;

    const target = targets.get(row.chargeId);
    const amountDiffers = hyosung.totalAmount !== undefined && hyosung.totalAmount !== row.amount;
    if (amountDiffers || (target !== undefined && target !== row.amount)) {
      findings.push({ receiptId: row.id, providerReceiptId, reason: 'AMOUNT_MISMATCH' });
    }
  }

  return findings;
}
