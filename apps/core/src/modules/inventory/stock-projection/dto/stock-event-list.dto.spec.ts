import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { createGlobalValidationPipe } from '../../../../platform/http/validation-pipe';
import { StockEventEditListQueryDto } from './stock-event-edit-list.dto';
import { StockEventListQueryDto } from './stock-event-list.dto';

const base = { warehouseId: '00000000-0000-0000-0000-000000000001', from: '2026-12-01', to: '2026-12-21' };

async function errorsOf(input: Record<string, unknown>) {
  return validate(plainToInstance(StockEventListQueryDto, input));
}

const messagesOf = (errors: Awaited<ReturnType<typeof errorsOf>>) =>
  errors.map((error) => [error.property, ...Object.values(error.constraints ?? {})]);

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

  it('asks for one of the two periods when neither is given', async () => {
    const required = [['from', '입출고일이나 입력일시 중 하나는 골라 주세요']];

    expect(messagesOf(await errorsOf({}))).toEqual(required);
    expect(messagesOf(await errorsOf({ warehouseId: base.warehouseId }))).toEqual(required);
  });

  it('needs no period when one event is asked', async () => {
    expect(await invalidFields({ eventId: '019d0001-0001-7000-a000-00000000000a' })).toEqual([]);
    expect(await invalidFields({ eventId: 'abc' })).toEqual(['eventId']);
  });

  it('accepts only the recorded period, or both periods, without a warehouse', async () => {
    const recorded = { recordedFrom: '2026-12-01', recordedTo: '2026-12-21' };

    expect(await invalidFields(recorded)).toEqual([]);
    expect(await invalidFields({ ...recorded, from: '2026-01-01', to: '2026-01-31' })).toEqual([]);
  });

  it.each([
    [{ from: '2026-12-01' }, 'to'],
    [{ to: '2026-12-01' }, 'from'],
    [{ recordedFrom: '2026-12-01' }, 'recordedTo'],
    [{ recordedTo: '2026-12-01' }, 'recordedFrom'],
    [{ eventId: '019d0001-0001-7000-a000-00000000000a', from: '2026-12-01' }, 'to'],
  ])('rejects a period without its pair: %j', async (input, property) => {
    expect(messagesOf(await errorsOf(input))).toEqual([[property, '시작일과 종료일을 함께 골라 주세요']]);
  });

  it('limits the recorded period to 92 days on its own', async () => {
    expect(await invalidFields({ recordedFrom: '2026-01-01', recordedTo: '2026-04-02' })).toEqual([]);
    expect(messagesOf(await errorsOf({ ...base, recordedFrom: '2026-01-01', recordedTo: '2026-04-03' }))).toEqual([
      ['recordedTo', '기간은 92일까지 볼 수 있어요'],
    ]);
  });

  it('accepts the search basis, supplier, actor and note status, and rejects unknown ones', async () => {
    const id = '019d0001-0001-7000-a000-00000000000a';

    expect(
      await invalidFields({ ...base, searchBy: 'barcode', supplierId: id, actorId: id, noteStatus: 'in_progress' }),
    ).toEqual([]);
    expect(
      (await invalidFields({ ...base, searchBy: 'code', supplierId: 'a', actorId: 'b', noteStatus: 'open' })).sort(),
    ).toEqual(['actorId', 'noteStatus', 'searchBy', 'supplierId']);
  });

  it('keeps accepting what the old warehouse app sends', async () => {
    const sent = { ...base, type: 'in', search: '글루', page: '3', limit: '20' };
    const pipe = createGlobalValidationPipe();

    await expect(pipe.transform(sent, { type: 'query', metatype: StockEventListQueryDto })).resolves.toEqual({
      ...sent,
      page: 3,
      limit: 20,
      searchBy: 'all',
    });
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

describe('StockEventEditListQueryDto', () => {
  const fieldsOf = async (input: Record<string, unknown>) =>
    (await validate(plainToInstance(StockEventEditListQueryDto, input))).map((error) => error.property);

  it('needs a kind and takes a period only when both days are given', async () => {
    expect(await fieldsOf({})).toEqual(['kind']);
    expect(await fieldsOf({ kind: 'edit' })).toEqual([]);
    expect(await fieldsOf({ kind: 'delete', from: '2026-12-01', to: '2026-12-21', search: '글루' })).toEqual([]);
    expect(await fieldsOf({ kind: 'delete', from: '2026-12-01' })).toEqual(['to']);
    expect(await fieldsOf({ kind: 'delete', from: '2026-01-01', to: '2026-04-03' })).toEqual(['to']);
    expect(await fieldsOf({ kind: 'remove' })).toEqual(['kind']);
  });
});
