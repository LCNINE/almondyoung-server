import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { StockEventListQueryDto } from './stock-event-list.dto';

const base = { warehouseId: '00000000-0000-0000-0000-000000000001', from: '2026-12-01', to: '2026-12-21' };

async function errorsOf(input: Record<string, unknown>) {
  return validate(plainToInstance(StockEventListQueryDto, input));
}

async function invalidFields(input: Record<string, unknown>) {
  return (await errorsOf(input)).map((error) => error.property);
}

describe('StockEventListQueryDto', () => {
  it('accepts the required fields with the default warehouse UUID', async () => {
    expect(await invalidFields(base)).toEqual([]);
  });

  it('accepts a type, a search word and numeric page strings', async () => {
    expect(await invalidFields({ ...base, type: 'adjust', search: '샴푸', page: '2', limit: '100' })).toEqual([]);
  });

  it('defaults page to 1 and limit to 20', () => {
    const dto = plainToInstance(StockEventListQueryDto, base);

    expect(dto.page).toBe(1);
    expect(dto.limit).toBe(20);
  });

  it('requires warehouseId, from and to', async () => {
    expect((await invalidFields({})).sort()).toEqual(['from', 'to', 'warehouseId']);
  });

  it('rejects a malformed warehouse id and dates that are not on the calendar', async () => {
    expect((await invalidFields({ warehouseId: 'abc', from: '2026-02-31', to: '2026-1-1' })).sort()).toEqual([
      'from',
      'to',
      'warehouseId',
    ]);
  });

  it('accepts 92 days counting the start day and rejects the 93rd day with the period message', async () => {
    expect(await invalidFields({ ...base, from: '2026-01-01', to: '2026-04-02' })).toEqual([]);

    const errors = await errorsOf({ ...base, from: '2026-01-01', to: '2026-04-03' });

    expect(errors.map((error) => error.property)).toEqual(['to']);
    expect(Object.values(errors[0].constraints ?? {})).toEqual(['기간은 92일까지 볼 수 있어요']);
  });

  it('accepts a single day and rejects a start day after the end day', async () => {
    expect(await invalidFields({ ...base, from: '2026-12-21', to: '2026-12-21' })).toEqual([]);

    const errors = await errorsOf({ ...base, from: '2026-12-22', to: '2026-12-21' });

    expect(errors.map((error) => error.property)).toEqual(['to']);
    expect(Object.values(errors[0].constraints ?? {})).toEqual(['시작일이 종료일보다 늦어요']);
  });

  it('rejects a limit over 100', async () => {
    expect(await invalidFields({ ...base, limit: '101' })).toEqual(['limit']);
  });

  it('rejects a type outside in, out, adjust and move', async () => {
    expect(await invalidFields({ ...base, type: 'scrap' })).toEqual(['type']);
  });
});
