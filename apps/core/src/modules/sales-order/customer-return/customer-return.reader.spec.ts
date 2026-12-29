import { wmsTables } from '../../inventory/schema/inventory.schema';
import { dbDouble, queryDouble } from './__support__/doubles';
import { CustomerReturnReader } from './customer-return.reader';

describe('CustomerReturnReader.findById', () => {
  it.each(['포장이 찢어졌어요', null])('저장된 메모 %p를 상세에 싣는다', async (note) => {
    const record: typeof wmsTables.customerReturns.$inferSelect = {
      id: 'cr_1',
      salesOrderId: 'so_1',
      channelReturnId: 'ret_1',
      channelRequestId: 'req_1',
      status: 'expected',
      kind: 'return',
      reason: 'defective',
      note,
      feeBearer: 'seller',
      requestedBy: 'customer',
      windowOverrideReason: null,
      requestedAt: new Date('2026-10-29T00:00:00.000Z'),
      cancelledAt: null,
      warehouseId: null,
      destinationWarehouseId: null,
      arrivedAt: null,
      inspectedAt: null,
      inspectedBy: null,
      settledAt: null,
      settlement: null,
      settlementOutcome: null,
      prepayment: null,
      csResolution: null,
      exchangeReleasedAt: null,
      exchangeReleasedBy: null,
      createdAt: new Date('2026-10-29T00:00:00.000Z'),
      updatedAt: new Date('2026-10-29T00:00:00.000Z'),
    };
    const query = {
      from: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      leftJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      limit: jest
        .fn()
        .mockResolvedValue([{ record, channelOrderId: 'order_1', displayOrderNo: null, salesChannel: 'medusa' }]),
      orderBy: jest.fn().mockResolvedValue([]),
    };
    const trx = { select: jest.fn(() => query) };
    const reader = new CustomerReturnReader(dbDouble(trx));

    expect(await reader.findById('cr_1')).toMatchObject({ id: 'cr_1', note });
  });
});

describe('CustomerReturnReader.list', () => {
  it('목록 행에 접수·도착 수량과 줄별 상품을 순서대로 싣는다', async () => {
    const lines = [
      { customerReturnId: 'cr_1', quantity: 2, missingQty: 0, productName: '첫 상품' },
      { customerReturnId: 'cr_1', quantity: 1, missingQty: 0, productName: '둘째 상품' },
    ];
    const results: unknown[] = [
      [
        {
          record: {
            id: 'cr_1',
            salesOrderId: 'so_1',
            status: 'arrived',
            kind: 'return',
            requestedAt: new Date('2026-10-29T00:00:00.000Z'),
            arrivedAt: new Date('2026-10-30T00:00:00.000Z'),
          },
          channelOrderId: 'order_1',
          displayOrderNo: null,
          customerName: '홍길동',
        },
      ],
      lines,
      [{ customerReturnId: 'cr_1', qty: 5 }],
      [{ customerReturnId: 'cr_1', qty: 3 }],
      [],
    ];
    const trx = { select: jest.fn(() => queryDouble(results.shift())) };
    const reader = new CustomerReturnReader(dbDouble(trx));

    const page = await reader.list({ bucket: 'receiving', limit: 50, offset: 0 }, new Date('2026-10-30T01:00:00.000Z'));

    expect(page.items).toEqual([
      expect.objectContaining({
        id: 'cr_1',
        expectedQty: 5,
        arrivedQty: 3,
        lines: [
          { productName: '첫 상품', quantity: 2 },
          { productName: '둘째 상품', quantity: 1 },
        ],
      }),
    ]);
  });
});

describe('CustomerReturnReader.listForReceiving', () => {
  it('저장된 사유를 수령 목록에 싣는다', async () => {
    const query = {
      from: jest.fn().mockReturnThis(),
      innerJoin: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      orderBy: jest.fn().mockResolvedValue([]),
      groupBy: jest.fn().mockResolvedValue([]),
    };
    const candidates = {
      ...query,
      where: jest.fn().mockResolvedValue([
        {
          id: 'cr_1',
          salesOrderId: 'so_1',
          status: 'arrived',
          reason: 'wrong_item',
          requestedAt: new Date('2026-10-29T00:00:00.000Z'),
          csResolution: null,
          channelOrderId: 'order_1',
          displayOrderNo: null,
          customerName: '홍길동',
        },
      ]),
    };
    const trx = { select: jest.fn().mockReturnValue(query).mockReturnValueOnce(candidates) };
    const reader = new CustomerReturnReader(dbDouble(trx));

    const page = await reader.listForReceiving({ warehouseId: 'w_1', limit: 100 });

    expect(trx.select).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ reason: wmsTables.customerReturns.reason }),
    );
    expect(page.items).toEqual([expect.objectContaining({ id: 'cr_1', reason: 'wrong_item' })]);
  });

  it.each([
    { supplierDelivered: false, listed: [] },
    { supplierDelivered: true, listed: ['cr_1'] },
  ])(
    '창고 상자가 배송됐어도 공급처 상자 배송 확인($supplierDelivered) 뒤에만 싣는다',
    async ({ supplierDelivered, listed }) => {
      const candidate = {
        id: 'cr_1',
        salesOrderId: 'so_1',
        status: 'expected',
        warehouseId: null,
        destinationWarehouseId: 'w_1',
        requestedAt: new Date('2026-10-29T00:00:00.000Z'),
        csResolution: null,
        channelOrderId: 'order_1',
        displayOrderNo: null,
        customerName: null,
      };
      const parcels = [
        { customer_return_id: 'cr_1', supplier_id: null, warehouse_id: 'w_1' },
        ...(supplierDelivered ? [{ customer_return_id: 'cr_1', supplier_id: 's_1', warehouse_id: null }] : []),
      ];
      const trx = {
        select: jest.fn(() => queryDouble([])).mockReturnValueOnce(queryDouble([candidate])),
        execute: jest
          .fn()
          .mockResolvedValueOnce([{ customer_return_id: 'cr_1' }])
          .mockResolvedValueOnce(parcels)
          .mockResolvedValueOnce([{ sales_order_id: 'so_1', warehouse_id: 'w_1' }]),
      };
      const reader = new CustomerReturnReader(dbDouble(trx));

      const page = await reader.listForReceiving({ warehouseId: 'w_1', limit: 100 });

      expect(page.items.map((item) => item.id)).toEqual(listed);
    },
  );
});
