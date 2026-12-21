import { BadRequestError } from '@app/shared';
import { LedgerQueryService } from './ledger-query.service';
import type { LedgerQuestionManager } from './ledger-question.manager';
import type { LedgerQuestionReader } from './ledger-question.reader';
import type { LedgerQueryRunner } from './read-model/ledger-query.runner';

const goodSpec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };

describe('LedgerQueryService', () => {
  const run = jest.fn().mockResolvedValue({ total: 0 });
  const list = jest.fn().mockResolvedValue({ columns: ['customer_key'], rows: [] });
  const matched = jest.fn().mockResolvedValue({ count: 0, names: [] });
  const cell = jest.fn().mockResolvedValue({ count: 0, amount: 0, items: [] });
  const record = jest.fn().mockResolvedValue({ id: 'id-1', status: 'ok' });
  const service = new LedgerQueryService(
    { run, list, matched, cell } as unknown as LedgerQueryRunner,
    { record } as unknown as LedgerQuestionManager,
    {} as unknown as LedgerQuestionReader,
  );

  beforeEach(() => {
    run.mockClear();
    list.mockClear();
    matched.mockClear();
    cell.mockClear();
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

  it('예시 목록을 준다', () => {
    const examples = service.examples();
    expect(examples.length).toBeGreaterThan(0);
    expect(examples[0]).toEqual(expect.objectContaining({ id: expect.any(String), question: expect.any(String), spec: expect.any(Object) }));
  });

  it('칸 내역의 기간은 실제 날짜여야 한다', async () => {
    for (const period of ['2026-13-01', '2026-02-30', 'x', '20260101']) {
      await expect(service.cell({ key: 'C-AAAAAAAAAAAA', period, zoom: 'm' })).rejects.toThrow(BadRequestError);
    }
    await expect(service.cell({ key: '', period: '2026-01-01', zoom: 'm' })).rejects.toThrow(BadRequestError);
    expect(cell).not.toHaveBeenCalled();
    await service.cell({ key: 'C-AAAAAAAAAAAA', period: '2026-01-01', zoom: 'm' });
    expect(cell).toHaveBeenCalledWith({ key: 'C-AAAAAAAAAAAA', period: '2026-01-01', zoom: 'm' });
  });

  it('걸린 상품 이름도 명세 검증을 거친다', async () => {
    await expect(service.matched({ spec: { entity: 'product' } })).rejects.toThrow(BadRequestError);
    await service.matched({ spec: { ...goodSpec, product_pattern: '테이프' } });
    expect(matched).toHaveBeenCalledWith(expect.objectContaining({ product_pattern: '테이프' }), {});
  });

  it('줄 원본은 밖에서 정할 수 없다', async () => {
    await service.run({ spec: goodSpec, source: 'fact_customer_orders' } as never);
    expect(run.mock.calls[0][1]).toEqual({ zoom: 'm', bin: null });
    await service.list({ spec: goodSpec, bin: '2024', source: 'fact_customer_orders' } as never);
    expect(list).toHaveBeenCalledWith(expect.anything(), { bin: '2024' });
  });

  it('질문 기록은 판정자에게 그대로 넘긴다', async () => {
    const input = { userId: 'user-1', question: '고객 수', spec: goodSpec, model: 'm-1' };
    expect(await service.record(input)).toEqual({ id: 'id-1', status: 'ok' });
    expect(record).toHaveBeenCalledWith(input);
  });
});
