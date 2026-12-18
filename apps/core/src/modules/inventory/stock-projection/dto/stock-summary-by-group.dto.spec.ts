import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { GetStockSummaryByGroupQueryDto } from './stock-summary-by-group.dto';

async function invalidFields(input: Record<string, unknown>) {
  return (await validate(plainToInstance(GetStockSummaryByGroupQueryDto, input))).map((error) => error.property);
}

describe('GetStockSummaryByGroupQueryDto', () => {
  it('accepts optional filters, numeric query strings and the default warehouse UUID', async () => {
    expect(await invalidFields({})).toEqual([]);
    expect(
      await invalidFields({
        warehouseId: '00000000-0000-0000-0000-000000000001',
        supplierId: '11111111-1111-4111-8111-111111111111',
        search: 'hat',
        queue: 'unshipped',
        page: '2',
        limit: '10',
      }),
    ).toEqual([]);
  });

  it.each([
    'unshipped',
    'shortage',
    'below_safety_stock',
    'out_of_stock',
    'in_stock',
    'has_safety_stock',
    'negative',
    'no_unshipped',
  ])('accepts queue %s', async (queue) => {
    expect(await invalidFields({ queue })).toEqual([]);
  });

  it('accepts several queues joined by commas and rejects an unknown one among them', async () => {
    expect(await invalidFields({ queue: 'unshipped,below_safety_stock' })).toEqual([]);
    expect(await invalidFields({ queue: 'unshipped,reserved' })).toEqual(['queue']);
  });

  it('accepts search criteria, a second keyword and two option keywords', async () => {
    expect(
      await invalidFields({
        searchBy: 'barcode',
        search2: 'x',
        searchBy2: 'location',
        optionSearch: 'a',
        optionSearch2: 'b',
      }),
    ).toEqual([]);
  });

  it.each(['all', 'name', 'barcode', 'location', 'supplier'])('accepts search criterion %s', async (searchBy) => {
    expect(await invalidFields({ searchBy, searchBy2: searchBy })).toEqual([]);
  });

  it('rejects an unknown search criterion', async () => {
    expect(await invalidFields({ searchBy: 'grade', searchBy2: 'grade' })).toEqual(['searchBy', 'searchBy2']);
  });

  it('accepts sale status, sold-out state and date ranges', async () => {
    expect(
      await invalidFields({
        saleStatus: 'on_sale',
        soldOut: 'partial',
        registeredFrom: '2026-12-01',
        registeredTo: '2026-12-17',
        restockFrom: '2026-12-20',
        restockTo: '2026-12-31',
      }),
    ).toEqual([]);
  });

  it('rejects an unknown sale status, sold-out state and malformed dates', async () => {
    expect(
      await invalidFields({
        saleStatus: 'selling',
        soldOut: 'sold_out',
        registeredFrom: '2026-1-1',
        registeredTo: '20261217',
        restockFrom: '2026/12/20',
        restockTo: 'tomorrow',
      }),
    ).toEqual(['saleStatus', 'soldOut', 'registeredFrom', 'registeredTo', 'restockFrom', 'restockTo']);
  });

  it('rejects malformed identifiers, unknown queues and invalid pagination', async () => {
    expect(
      await invalidFields({
        warehouseId: 'bad',
        supplierId: 'bad',
        queue: 'reserved',
        page: '0',
        limit: '1.5',
        search: [],
      }),
    ).toEqual(expect.arrayContaining(['warehouseId', 'supplierId', 'queue', 'page', 'limit', 'search']));
  });
});
