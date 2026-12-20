import { BadRequestError } from '@app/shared';
import { LedgerQueryService } from './ledger-query.service';
import type { LedgerQueryRunner } from './read-model/ledger-query.runner';

const goodSpec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };

describe('LedgerQueryService', () => {
  const run = jest.fn().mockResolvedValue({ total: 0 });
  const list = jest.fn().mockResolvedValue({ columns: ['customer_key'], rows: [] });
  const service = new LedgerQueryService({ run, list } as unknown as LedgerQueryRunner);

  beforeEach(() => {
    run.mockClear();
    list.mockClear();
  });

  it('잘못된 명세는 실행기에 가지 않는다', async () => {
    await expect(service.run({ spec: { ...goodSpec, values: [{ name: 'total', expr: '(select 1)' }] } })).rejects.toThrow(BadRequestError);
    await expect(service.list({ spec: { entity: 'product' } })).rejects.toThrow(BadRequestError);
    expect(run).not.toHaveBeenCalled();
    expect(list).not.toHaveBeenCalled();
  });

  it('확대 단위와 고른 묶음의 기본값을 채운다', async () => {
    await service.run({ spec: goodSpec });
    expect(run).toHaveBeenCalledWith(expect.objectContaining({ entity: 'customer' }), { zoom: 'm', bin: null });
    await service.run({ spec: goodSpec, zoom: 'y', bin: 2 });
    expect(run).toHaveBeenLastCalledWith(expect.anything(), { zoom: 'y', bin: 2 });
  });

  it('줄 원본은 밖에서 정할 수 없다', async () => {
    await service.run({ spec: goodSpec, source: 'fact_customer_orders' } as never);
    expect(run.mock.calls[0][1]).toEqual({ zoom: 'm', bin: null });
    await service.list({ spec: goodSpec, bin: '2024', source: 'fact_customer_orders' } as never);
    expect(list).toHaveBeenCalledWith(expect.anything(), { bin: '2024' });
  });
});
