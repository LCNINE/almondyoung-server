import { HyosungCashReceipt } from '../../cms/cms-api.client';
import { CashReceipt } from '../../types';
import { auditReceipts, uncheckedIds } from './hyosung-cash-receipt-audit';

function row(providerReceiptId: string, amount: number, overrides: Partial<CashReceipt> = {}): CashReceipt {
  return {
    id: 'row1',
    chargeId: 'charge1',
    status: 'ISSUED',
    provider: 'HYOSUNG_CMS',
    providerReceiptId,
    amount,
    requestPayload: null,
    ...overrides,
  } as CashReceipt;
}

const issuedRow = (providerReceiptId: string, amount: number) => row(providerReceiptId, amount);

function hy(cashReceiptId: string, status: string, totalAmount?: number): HyosungCashReceipt {
  return { cashReceiptId, status, totalAmount };
}

const t = new Map<string, number>();

describe('auditReceipts', () => {
  it('flags a receipt we hold as issued that Hyosung shows canceled', () => {
    expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '취소 완료', 4990)], t)).toEqual([
      { receiptId: 'row1', providerReceiptId: 'R1', reason: 'STATUS_MISMATCH' },
    ]);
  });

  it('flags a receipt that only Hyosung has', () => {
    expect(auditReceipts([], [hy('R9', '발급 완료', 4990)], t)).toEqual([
      { receiptId: null, providerReceiptId: 'R9', reason: 'ONLY_AT_HYOSUNG' },
    ]);
  });

  it('does not flag a receipt only Hyosung has once Hyosung shows it canceled', () => {
    expect(auditReceipts([], [hy('R9', '취소 완료', 4990)], t)).toEqual([]);
  });

  it('flags a live receipt whose amount is not the target', () => {
    expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], new Map([['charge1', 898]]))).toEqual([
      { receiptId: 'row1', providerReceiptId: 'R1', reason: 'AMOUNT_MISMATCH' },
    ]);
  });

  it('passes a live receipt that matches its target', () => {
    expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], new Map([['charge1', 4990]]))).toEqual(
      [],
    );
  });

  it('flags a live receipt whose Hyosung amount differs from ours', () => {
    expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 898)], new Map([['charge1', 4990]]))).toEqual([
      { receiptId: 'row1', providerReceiptId: 'R1', reason: 'AMOUNT_MISMATCH' },
    ]);
  });

  it('flags a canceled or failed receipt that Hyosung shows issued', () => {
    const ours = [
      row('R1', 4990, { id: 'row1', status: 'CANCELED' }),
      row('R2', 4990, { id: 'row2', status: 'FAILED' }),
    ];

    expect(auditReceipts(ours, [hy('R1', '발급 완료', 4990), hy('R2', '발급 완료', 4990)], t)).toEqual([
      { receiptId: 'row1', providerReceiptId: 'R1', reason: 'STATUS_MISMATCH' },
      { receiptId: 'row2', providerReceiptId: 'R2', reason: 'STATUS_MISMATCH' },
    ]);
  });

  it('passes matching canceled receipts without looking at the target', () => {
    const ours = [row('R1', 4990, { status: 'CANCELED' })];

    expect(auditReceipts(ours, [hy('R1', '취소 완료', 4990)], new Map([['charge1', 0]]))).toEqual([]);
  });

  it('leaves pending receipts and cancels in flight to the 10-minute job', () => {
    const ours = [
      row('R1', 4990, { id: 'row1', status: 'PENDING' }),
      row('R2', 4990, { id: 'row2', requestPayload: { hyosungCancel: { requestedAt: '2026-12-09T00:00:00.000Z' } } }),
    ];

    expect(
      auditReceipts(ours, [hy('R1', '발급 완료', 4990), hy('R2', '취소 완료', 4990)], new Map([['charge1', 898]])),
    ).toEqual([]);
  });

  it('skips the amount check when the target is unknown', () => {
    expect(auditReceipts([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], t)).toEqual([]);
  });

  it('keeps one finding per Hyosung id, status before amount', () => {
    const theirs = [
      hy('R1', '발급 완료', 898),
      hy('R1', '취소 완료', 4990),
      hy('R9', '발급 완료', 1),
      hy('R9', '발급 완료', 1),
    ];

    expect(auditReceipts([issuedRow('R1', 4990)], theirs, t)).toEqual([
      { receiptId: 'row1', providerReceiptId: 'R1', reason: 'STATUS_MISMATCH' },
      { receiptId: null, providerReceiptId: 'R9', reason: 'ONLY_AT_HYOSUNG' },
    ]);
  });
});

describe('uncheckedIds', () => {
  const targets = new Map([['charge1', 4990]]);

  it('treats pending rows and cancels in flight as not checked', () => {
    const ours = [
      row('R1', 4990, { id: 'row1', status: 'PENDING' }),
      row('R2', 4990, { id: 'row2', requestPayload: { hyosungCancel: { requestedAt: '2026-12-09T00:00:00.000Z' } } }),
    ];

    expect(uncheckedIds(ours, [hy('R1', '발급 완료', 4990), hy('R2', '취소 완료', 4990)], targets)).toEqual(
      new Set(['R1', 'R2']),
    );
  });

  it('treats a live receipt without a Hyosung amount as not checked', () => {
    expect(uncheckedIds([issuedRow('R1', 4990)], [hy('R1', '발급 완료')], targets)).toEqual(new Set(['R1']));
  });

  it('treats a live receipt without a target as not checked', () => {
    expect(uncheckedIds([issuedRow('R1', 4990)], [hy('R1', '발급 완료', 4990)], t)).toEqual(new Set(['R1']));
  });

  it('counts matched, canceled and only-at-Hyosung ids as checked', () => {
    const ours = [issuedRow('R1', 4990), row('R2', 4990, { id: 'row2', status: 'CANCELED' })];
    const theirs = [hy('R1', '발급 완료', 4990), hy('R2', '취소 완료', 4990), hy('R9', '발급 완료', 1)];

    expect(uncheckedIds(ours, theirs, targets)).toEqual(new Set());
  });
});
