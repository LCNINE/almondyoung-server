import { HttpService } from '@nestjs/axios';
import { CoupangProductClient } from '../../adapters/coupang/clients';
import { CoupangPausedError } from '../../adapters/coupang/clients/coupang-rate-limiter';
import { CoupangStockWriter } from './coupang-stock.writer';

describe('CoupangStockWriter', () => {
  let update: jest.SpyInstance;
  let writer: CoupangStockWriter;

  beforeEach(() => {
    const client = new CoupangProductClient(new HttpService());
    update = jest.spyOn(client, 'updateStock').mockResolvedValue();
    writer = new CoupangStockWriter(client);
  });

  afterEach(() => jest.restoreAllMocks());

  const sendAll = async (...rows: [string, number][]) => {
    const plan = rows.map(([channelItemId, quantity]) => ({ channelItemId, quantity, cause: 'changed' as const }));
    const { batches, unsendable } = writer.batches(plan);
    const unsupported = [...unsendable];
    for (const { key, sends } of batches) {
      const prepared = await writer.prepare(key, sends);
      unsupported.push(...prepared.unsupported);
      await writer.write(prepared.write);
    }
    return unsupported;
  };

  it('옵션마다 한 번씩, 계획 순서대로', async () => {
    await sendAll(['1', 0], ['2', 5]);

    expect(update.mock.calls).toEqual([
      ['1', 0],
      ['2', 5],
    ]);
  });

  it('숫자가 아닌 id 는 부르지 않는다', async () => {
    const unsupported = await sendAll(['12/../34', 3]);

    expect(unsupported).toEqual([{ channelItemId: '12/../34', reason: '쿠팡 옵션 ID가 아닙니다' }]);
    expect(update).not.toHaveBeenCalled();
  });

  it('제한기가 멈춘 것, 쿠팡 장애, 그 옵션만의 거절을 가른다', () => {
    const failed = (status: number) => writer.failureKind(Object.assign(new Error(), { status }));

    expect(writer.failureKind(new CoupangPausedError(new Date()))).toBe('paused');
    expect([failed(403), failed(400)]).toEqual(['unavailable', 'rejected']);
    expect(writer.restAfterRejectionMs).toBe(2000);
  });
});
