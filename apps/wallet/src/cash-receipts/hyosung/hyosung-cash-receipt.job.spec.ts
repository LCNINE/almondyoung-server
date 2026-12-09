import { HyosungCashReceiptJob } from './hyosung-cash-receipt.job';

describe('HyosungCashReceiptJob', () => {
  it('job runs resolve, reconcile, sweep even if one throws', async () => {
    const manager = {
      resolvePending: jest.fn().mockRejectedValue(new Error('db down')),
      reconcileFlagged: jest.fn().mockRejectedValue(new Error('timeout')),
      sweepMissedIssues: jest.fn().mockResolvedValue({ scanned: 0 }),
    };

    await expect(new HyosungCashReceiptJob(manager as never).run()).resolves.toBeUndefined();

    expect(manager.resolvePending).toHaveBeenCalledWith(50);
    expect(manager.reconcileFlagged).toHaveBeenCalledWith(50);
    expect(manager.sweepMissedIssues).toHaveBeenCalledWith(50);
  });

  it('runs the steps in order: resolve, reconcile, sweep', async () => {
    const order: string[] = [];
    const record = (name: string) =>
      jest.fn().mockImplementation(() => {
        order.push(name);

        return Promise.resolve({ scanned: 1 });
      });
    const manager = {
      resolvePending: record('resolve'),
      reconcileFlagged: record('reconcile'),
      sweepMissedIssues: record('sweep'),
    };

    await new HyosungCashReceiptJob(manager as never).run();

    expect(order).toEqual(['resolve', 'reconcile', 'sweep']);
  });
});
