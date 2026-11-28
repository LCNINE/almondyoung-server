import { DbService } from '@app/db';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import type { DriftSummary } from './allocation-diff';
import { StockAllocationJudge } from './stock-allocation.judge';

function summary(driftedLines: number): DriftSummary {
  return {
    checkedKeys: 3,
    driftedKeys: driftedLines > 0 ? 1 : 0,
    driftedLines,
    shipmentsLosing: 0,
    shipmentsGaining: 0,
    maxShipmentsPerKey: 0,
    sample: [],
  };
}

describe('StockAllocationJudge.scheduledJudge', () => {
  let currentKey: string | undefined;
  let setDrift: jest.Mock;
  let judge: StockAllocationJudge;

  beforeEach(() => {
    currentKey = undefined;
    setDrift = jest.fn();
    judge = new StockAllocationJudge(
      { currentDatabaseKey: () => currentKey } as unknown as DbService<typeof wmsSchema>,
      { setStockAllocationDrift: setDrift } as unknown as MetricsService,
    );
  });

  it('DB 마다 잰 «다른 줄 수»를 더해 게이지에 쓴다', async () => {
    const judged = jest.spyOn(judge, 'judge');

    currentKey = 'db-a';
    judged.mockResolvedValueOnce(summary(2));
    await judge.scheduledJudge();
    currentKey = 'db-b';
    judged.mockResolvedValueOnce(summary(3));
    await judge.scheduledJudge();

    expect(setDrift).toHaveBeenLastCalledWith(5);
  });

  it('같은 DB 를 다시 재면 그 DB 의 값만 바뀐다', async () => {
    const judged = jest.spyOn(judge, 'judge');

    currentKey = 'db-a';
    judged.mockResolvedValueOnce(summary(2));
    await judge.scheduledJudge();
    currentKey = 'db-b';
    judged.mockResolvedValueOnce(summary(3));
    await judge.scheduledJudge();
    currentKey = 'db-a';
    judged.mockResolvedValueOnce(summary(0));
    await judge.scheduledJudge();

    expect(setDrift).toHaveBeenLastCalledWith(3);
  });

  it('차이가 없으면 게이지에 0 을 쓴다', async () => {
    jest.spyOn(judge, 'judge').mockResolvedValueOnce(summary(0));

    await judge.scheduledJudge();

    expect(setDrift).toHaveBeenCalledWith(0);
  });

  it('재다가 던지면 삼키지 않는다 — 크론 러너가 그 DB 의 실패로 남기고 다음 DB 로 간다', async () => {
    const judged = jest.spyOn(judge, 'judge');
    currentKey = 'db-a';
    judged.mockRejectedValueOnce(new Error('boom'));

    await expect(judge.scheduledJudge()).rejects.toThrow('boom');
    expect(setDrift).not.toHaveBeenCalled();

    currentKey = 'db-b';
    judged.mockResolvedValueOnce(summary(1));
    await judge.scheduledJudge();
    expect(setDrift).toHaveBeenLastCalledWith(1);
  });
});
