import { receiptActionPolicy, ReceiptPolicyFacts, toHistoryCancelBlockReason } from './inbound-receipt-policy';

const facts: ReceiptPolicyFacts = {
  receiptStatus: 'posted',
  quantity: 10,
  canceledQty: 0,
  returnedQty: 0,
  putawayFromOriginQty: 0,
  originValid: true,
  eventExists: true,
  isStagingOrigin: true,
  invalidReceipt: false,
  onHandQty: 10,
  bucketPendingQty: 10,
  custodyQty: 0,
};

describe('receiptActionPolicy priority contract', () => {
  it.each([
    ['canceled beats missing', { canceledQty: 10, originValid: false }, 'CANCELED', 'CANCELED'],
    ['voided', { receiptStatus: 'voided' }, 'CANCELED', 'CANCELED'],
    [
      'missing origin beats inconsistent',
      { originValid: false, onHandQty: 0 },
      'MISSING_ORIGIN_OR_EVENT',
      'MISSING_ORIGIN_OR_EVENT',
    ],
    ['missing event', { eventExists: false }, 'MISSING_ORIGIN_OR_EVENT', 'MISSING_ORIGIN_OR_EVENT'],
    [
      'insufficient ledger beats shelf',
      { onHandQty: 9, isStagingOrigin: false },
      'ORIGIN_STOCK_INCONSISTENT',
      'ORIGIN_STOCK_INCONSISTENT',
    ],
    ['custody overlaps pending', { custodyQty: 1 }, 'ORIGIN_STOCK_INCONSISTENT', 'ORIGIN_STOCK_INCONSISTENT'],
    ['invalid counters', { invalidReceipt: true }, 'ORIGIN_STOCK_INCONSISTENT', 'ORIGIN_STOCK_INCONSISTENT'],
    ['shelf direct inbound can cancel', { isStagingOrigin: false, bucketPendingQty: 0 }, 'NOT_STAGING_ORIGIN', null],
    [
      'shelf cancellation cannot consume another pending line',
      { isStagingOrigin: false, bucketPendingQty: 10 },
      'NOT_STAGING_ORIGIN',
      'ORIGIN_STOCK_INCONSISTENT',
    ],
    [
      'nothing pending precedes putaway',
      { putawayFromOriginQty: 10, bucketPendingQty: 0 },
      'NOTHING_PENDING',
      'ALREADY_PUTAWAY',
    ],
    [
      'putaway beats return when nothing remains',
      { putawayFromOriginQty: 8, returnedQty: 2, bucketPendingQty: 0 },
      'NOTHING_PENDING',
      'ALREADY_PUTAWAY',
    ],
    ['fully returned', { returnedQty: 10, bucketPendingQty: 0 }, 'NOTHING_PENDING', 'RETURN_EXISTS'],
    ['partial return leaves the rest cancellable', { returnedQty: 2, bucketPendingQty: 8, onHandQty: 8 }, null, null],
    [
      'zero quantity is invalid, not canceled',
      { quantity: 0 },
      'ORIGIN_STOCK_INCONSISTENT',
      'ORIGIN_STOCK_INCONSISTENT',
    ],
    ['eligible', {}, null, null],
  ])('%s', (_name, changes, putawayBlockReason, cancelBlockReason) => {
    expect(receiptActionPolicy({ ...facts, ...changes } as ReceiptPolicyFacts)).toMatchObject({
      canPutaway: putawayBlockReason === null,
      putawayBlockReason,
      canCancel: cancelBlockReason === null,
      cancelBlockReason,
    });
  });

  it.each<[string, Partial<ReceiptPolicyFacts>, number, string | null, string | null]>([
    ['10개 중 2개를 적치', { putawayFromOriginQty: 2, onHandQty: 8, bucketPendingQty: 8 }, 8, null, null],
    [
      '10개를 모두 적치',
      { putawayFromOriginQty: 10, onHandQty: 0, bucketPendingQty: 0 },
      0,
      'ALREADY_PUTAWAY',
      'NOTHING_PENDING',
    ],
    ['3개를 취소', { canceledQty: 3, onHandQty: 7, bucketPendingQty: 7 }, 7, null, null],
    ['10개를 취소', { canceledQty: 10, onHandQty: 0, bucketPendingQty: 0 }, 0, 'CANCELED', 'CANCELED'],
    [
      '선반으로 바로 받은 10개 중 4개만 자유',
      { isStagingOrigin: false, onHandQty: 4, bucketPendingQty: 0 },
      4,
      null,
      'NOT_STAGING_ORIGIN',
    ],
    [
      '선반에 자유 수량이 없음',
      { isStagingOrigin: false, onHandQty: 3, bucketPendingQty: 0, custodyQty: 3 },
      0,
      'ORIGIN_STOCK_INCONSISTENT',
      'NOT_STAGING_ORIGIN',
    ],
  ])('%s: 취소와 회송은 남은 만큼', (_name, changes, qty, cancelBlockReason, putawayBlockReason) => {
    expect(receiptActionPolicy({ ...facts, ...changes })).toEqual({
      canPutaway: putawayBlockReason === null,
      putawayBlockReason,
      canCancel: cancelBlockReason === null,
      cancelBlockReason,
      cancelableQty: qty,
      returnableQty: qty,
    });
  });

  it.each([
    ['CANCELED', 'ALREADY_CANCELED'],
    ['ALREADY_PUTAWAY', 'PUTAWAY_EXISTS'],
    ['ORIGIN_STOCK_INCONSISTENT', 'INSUFFICIENT_ORIGIN_STOCK'],
    [null, null],
  ] as const)('maps %s to legacy %s', (reason, expected) => {
    expect(toHistoryCancelBlockReason(reason)).toBe(expected);
  });
});
