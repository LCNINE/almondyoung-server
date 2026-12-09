import { HyosungCashReceiptJob } from './hyosung-cash-receipt.job';

describe('HyosungCashReceiptJob', () => {
  afterEach(() => jest.restoreAllMocks());

  it('job runs resolve, reconcile, sweep even if one throws', async () => {
    const manager = {
      resolvePending: jest.fn().mockRejectedValue(new Error('db down')),
      reconcileFlagged: jest.fn().mockRejectedValue(new Error('timeout')),
      sweepMissedIssues: jest.fn().mockResolvedValue({ scanned: 0 }),
    };

    await expect(new HyosungCashReceiptJob(manager as never).run()).resolves.toBeUndefined();

    expect(manager.resolvePending).toHaveBeenCalledWith(50, expect.any(Number));
    expect(manager.reconcileFlagged).toHaveBeenCalledWith(50, expect.any(Number));
    expect(manager.sweepMissedIssues).toHaveBeenCalledWith(50, expect.any(Number));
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

  it('gives the run one 8-minute budget and skips the later steps once it is spent', async () => {
    let now = 0;
    jest.spyOn(Date, 'now').mockImplementation(() => now);
    const manager = {
      resolvePending: jest.fn().mockImplementation(() => {
        now = 8 * 60 * 1000;

        return Promise.resolve({ scanned: 50 });
      }),
      reconcileFlagged: jest.fn(),
      sweepMissedIssues: jest.fn(),
    };

    await new HyosungCashReceiptJob(manager as never).run();

    expect(manager.resolvePending).toHaveBeenCalledWith(50, 8 * 60 * 1000);
    expect(manager.reconcileFlagged).not.toHaveBeenCalled();
    expect(manager.sweepMissedIssues).not.toHaveBeenCalled();
  });

  it('runs the daily audit with its own budget', async () => {
    jest.spyOn(Date, 'now').mockReturnValue(1000);
    const manager = { auditAgainstHyosung: jest.fn().mockResolvedValue({ scanned: 3 }) };

    await new HyosungCashReceiptJob(manager as never).audit();

    expect(manager.auditAgainstHyosung).toHaveBeenCalledWith(1000 + 30 * 60 * 1000);
  });

  it('lets a failed audit reach the cron runner so the run is recorded as failed', async () => {
    const manager = { auditAgainstHyosung: jest.fn().mockRejectedValue(new Error('hyosung down')) };

    await expect(new HyosungCashReceiptJob(manager as never).audit()).rejects.toThrow('hyosung down');
  });
});
