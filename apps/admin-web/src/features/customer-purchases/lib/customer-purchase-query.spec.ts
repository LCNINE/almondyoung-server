import { filterFromParams, listQueryFromParams } from './customer-purchase-query';

describe('customer purchase query params', () => {
  it('defaults to net amount descending on the first page', () => {
    expect(listQueryFromParams({}, 50)).toEqual({ page: 1, limit: 50, sort: 'netAmount', order: 'desc' });
  });

  it('maps the preset filters to the API filter', () => {
    expect(
      filterFromParams({
        q: ' alpha ',
        net: '500000',
        orders: '5',
        recency: '90',
        repeat: 'true',
        marketing: 'true',
        sort: 'lastPurchaseOn',
        order: 'asc',
      }),
    ).toEqual({
      q: 'alpha',
      minNet: 500000,
      minOrders: 5,
      minDaysSince: 31,
      maxDaysSince: 90,
      repeat: true,
      marketingOnly: true,
      sort: 'lastPurchaseOn',
      order: 'asc',
    });
  });

  it('maps every recency bucket to a closed or open day range', () => {
    expect(filterFromParams({ recency: '30' })).toMatchObject({ minDaysSince: 0, maxDaysSince: 30 });
    expect(filterFromParams({ recency: '180' })).toMatchObject({ minDaysSince: 91, maxDaysSince: 180 });
    expect(filterFromParams({ recency: 'over180' })).toMatchObject({ minDaysSince: 181 });
    expect(filterFromParams({ recency: 'over180' }).maxDaysSince).toBeUndefined();
  });

  it('ignores values it does not know instead of sending them', () => {
    expect(filterFromParams({ sort: 'password', order: 'up', net: 'abc', repeat: 'maybe', recency: '7' })).toEqual({
      sort: 'netAmount',
      order: 'desc',
    });
  });
});
