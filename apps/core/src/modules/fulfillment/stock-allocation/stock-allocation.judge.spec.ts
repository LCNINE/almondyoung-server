import { Logger } from '@nestjs/common';
import { DbService } from '@app/db';
import { wmsSchema } from '../../inventory/schema/inventory.schema';
import { MetricsService } from '../../inventory/shared/services/metrics.service';
import type { DriftSummary } from './allocation-diff';
import { StockAllocationJudge } from './stock-allocation.judge';

function summary(driftedLines: number, strayReservations = 0): DriftSummary {
  return {
    checkedKeys: 3,
    driftedKeys: driftedLines > 0 ? 1 : 0,
    driftedLines,
    shipmentsLosing: 0,
    shipmentsGaining: 0,
    maxShipmentsPerKey: 0,
    qtyLosing: 0,
    qtyGaining: 0,
    gainOnlyKeys: 0,
    strayReservations,
    sample: [],
  };
}

describe('StockAllocationJudge.scheduledJudge', () => {
  let currentKey: string | undefined;
  let setDrift: jest.Mock<void, [database: string, lines: number, judgedAt: Date]>;
  let judge: StockAllocationJudge;

  beforeEach(() => {
    currentKey = undefined;
    setDrift = jest.fn<void, [database: string, lines: number, judgedAt: Date]>();
    judge = new StockAllocationJudge(
      { currentDatabaseKey: () => currentKey } as unknown as DbService<typeof wmsSchema>,
      { setStockAllocationDrift: setDrift } as unknown as MetricsService,
    );
  });

  it('잰 DB 의 키를 꼬리표로, 다른 줄 수와 잰 시각을 게이지에 쓴다', async () => {
    const judged = jest.spyOn(judge, 'judge');

    currentKey = 'db-a';
    judged.mockResolvedValueOnce(summary(2));
    await judge.scheduledJudge();
    currentKey = 'db-b';
    judged.mockResolvedValueOnce(summary(3));
    await judge.scheduledJudge();

    expect(setDrift.mock.calls.map(([database, lines]) => [database, lines])).toEqual([
      ['db-a', 2],
      ['db-b', 3],
    ]);
    expect(setDrift.mock.calls[0][2]).toBeInstanceOf(Date);
  });

  it('DB 가 하나뿐이면(키 없음) 꼬리표는 default 다', async () => {
    jest.spyOn(judge, 'judge').mockResolvedValueOnce(summary(0));

    await judge.scheduledJudge();

    expect(setDrift).toHaveBeenCalledWith('default', 0, expect.any(Date));
  });

  it('다른 줄이 없어도 떠돌이 예약이 있으면 warn 으로 남긴다', async () => {
    const warn = jest.spyOn(Logger.prototype, 'warn').mockImplementation();
    const log = jest.spyOn(Logger.prototype, 'log').mockImplementation();
    jest.spyOn(judge, 'judge').mockResolvedValueOnce(summary(0, 2));

    await judge.scheduledJudge();

    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('"strayReservations":2');
    expect(log).not.toHaveBeenCalled();
    warn.mockRestore();
    log.mockRestore();
  });

  it('재다가 던지면 삼키지 않고 게이지도 건드리지 않는다 — 잰 시각이 멈춘 것으로 실패가 보인다', async () => {
    currentKey = 'db-a';
    jest.spyOn(judge, 'judge').mockRejectedValueOnce(new Error('boom'));

    await expect(judge.scheduledJudge()).rejects.toThrow('boom');
    expect(setDrift).not.toHaveBeenCalled();
  });
});
