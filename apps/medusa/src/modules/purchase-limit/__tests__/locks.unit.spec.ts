import { isRetryableLedgerError, orderedLockIds, requireTxEm } from '../locks';
import { purchasedQuantity } from '../service';

describe('purchase limit lock protocol', () => {
  it('keys_sorted_deduped_by_actual_lock_id', () => {
    // Different raw hashes collide when the high bit is replaced.
    const hashes = ['9', '2', '9', '-9223372036854775806'];
    const expected = [-9223372036854775806n, -9223372036854775799n];

    expect(orderedLockIds('pair', hashes)).toEqual(expected);
    expect(orderedLockIds('pair', hashes.reverse())).toEqual(expected);
  });

  it('domains_disjoint', () => {
    expect(orderedLockIds('subject', ['0', '-1'])).toEqual([0n, 9223372036854775807n]);
    expect(orderedLockIds('pair', ['0', '-1'])).toEqual([-9223372036854775808n, -1n]);
  });

  it('bigint_precision_preserved', () => {
    expect(orderedLockIds('subject', ['9007199254740993', '9007199254740992'])).toEqual([
      9007199254740992n,
      9007199254740993n,
    ]);
  });

  it('rejects_missing_transaction', () => {
    expect(() => requireTxEm({})).toThrow(/transaction/i);
  });

  it.each(['55P03', '40P01', '40001'])('classifies %s for whole-transaction retry', (code) => {
    expect(isRetryableLedgerError({ code })).toBe(true);
  });

  it('does not retry an invariant violation or unknown failure', () => {
    expect(isRetryableLedgerError({ code: '23505' })).toBe(false);
    expect(isRetryableLedgerError(null)).toBe(false);
  });

  it('rejects unsafe SUM values before returning a rounded quantity', () => {
    expect(purchasedQuantity('9007199254740991')).toBe(Number.MAX_SAFE_INTEGER);
    expect(() => purchasedQuantity('9007199254740993')).toThrow(RangeError);
  });
});
