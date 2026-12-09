import { CustomerPrintProgressReader, customerPrintProgressStatus } from './customer-print-progress.reader';
import { type CustomerLineProgressRow, type PrintOrderReader } from './print-order.reader';
import { type PrintOrderStatus } from '../schema/print-order.schema';

describe('customerPrintProgressStatus', () => {
  it.each<[PrintOrderStatus, boolean, string | null]>([
    ['submitted', false, 'received'],
    ['submitted', true, 'in_production'],
    ['shipped', false, 'shipped'],
    ['shipped', true, 'shipped'],
    ['delivered', false, 'delivered'],
    ['pending', false, null],
    ['submitting', false, null],
    ['failed', false, null],
    ['unsupported', false, null],
    ['cancelling', true, null],
    ['cancelled', false, null],
    ['cancel_refused', true, null],
  ])('%s (in production %s) → %s', (status, vendorInProduction, expected) => {
    expect(customerPrintProgressStatus({ status, vendorInProduction })).toBe(expected);
  });
});

describe('CustomerPrintProgressReader', () => {
  const OWNER = 'customer-a';
  const OTHER = 'customer-b';

  function row(over: Partial<CustomerLineProgressRow> & { customerId: string }): CustomerLineProgressRow & {
    customerId: string;
  } {
    return {
      salesOrderLineId: 'line-1',
      channelOrderItemId: 'ordli_1',
      status: 'submitted',
      vendorInProduction: false,
      trackingNumber: null,
      ...over,
    };
  }

  const stored = [
    row({ customerId: OWNER, salesOrderLineId: 'line-1', channelOrderItemId: 'ordli_1' }),
    row({
      customerId: OWNER,
      salesOrderLineId: 'line-2',
      channelOrderItemId: 'ordli_2',
      status: 'shipped',
      trackingNumber: '123456789012',
    }),
    row({ customerId: OWNER, salesOrderLineId: 'line-3', channelOrderItemId: 'ordli_3', status: 'cancelled' }),
    row({
      customerId: OTHER,
      salesOrderLineId: 'line-9',
      channelOrderItemId: 'ordli_9',
      status: 'shipped',
      trackingNumber: '999',
    }),
  ];

  // 리더의 고객 조건을 그대로 흉내 낸다: 고객과 줄 id 가 둘 다 맞는 행만
  const fakeReader = {
    customerLineProgress: jest.fn((customerId: string, ids: string[]) =>
      Promise.resolve(
        stored
          .filter((r) => r.customerId === customerId && ids.includes(r.channelOrderItemId ?? ''))
          .map(({ customerId: _owner, ...r }) => r),
      ),
    ),
  };
  const reader = new CustomerPrintProgressReader(fakeReader as unknown as PrintOrderReader);

  it('maps own lines, adds the tracking number once shipped, and drops lines with no customer stage', async () => {
    const views = await reader.forCustomer(OWNER, ['ordli_1', 'ordli_2', 'ordli_3']);

    expect(views).toEqual([
      { salesOrderLineId: 'line-1', channelOrderItemId: 'ordli_1', status: 'received' },
      { salesOrderLineId: 'line-2', channelOrderItemId: 'ordli_2', status: 'shipped', trackingNumber: '123456789012' },
    ]);
    expect(fakeReader.customerLineProgress).toHaveBeenCalledWith(OWNER, ['ordli_1', 'ordli_2', 'ordli_3']);
  });

  it("returns nothing for another customer's line ids", async () => {
    expect(await reader.forCustomer(OWNER, ['ordli_9'])).toEqual([]);
  });
});
