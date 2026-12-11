import { orders } from '@/lib/api/domains';
import {
  orderWorkViewClient,
  type OrderWork,
} from '@/lib/api/domains/orders/order-work-view.client';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { findAddedOrderId, finishAddedOrder } from './finish-added-order';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    fulfillmentOrder: { previewAllocationTier: jest.fn() },
    salesOrders: {
      getSalesOrders: jest.fn(),
      searchSalesOrders: jest.fn(),
      getSalesOrderForCopy: jest.fn(),
    },
  },
}));
jest.mock('@/lib/api/domains/orders/order-work-view.client', () => ({
  orderWorkViewClient: { batch: jest.fn() },
}));

const batch = jest.mocked(orderWorkViewClient.batch);
const preview = jest.mocked(orders.fulfillmentOrder.previewAllocationTier);

const box = (shipmentId: string, lineIds: string[]) => ({
  shipmentId,
  status: 'draft',
  supplierBox: false,
  supplierName: null,
  manifestVersion: 1,
  lines: lineIds.map((id) => ({
    shipmentLineId: `${shipmentId}-${id}`,
    lineVersion: 1,
    salesOrderLineId: id,
    skuId: id,
    qty: 2,
    reservedQty: 0,
    allocationTier: null,
  })),
});
const work = (
  fulfillmentOrderId: string | null,
  boxes: ReturnType<typeof box>[]
) => [{ fulfillmentOrderId, boxes } as unknown as OrderWork];
const commands = () => ({
  split: jest.fn().mockResolvedValue(undefined),
  changeTier: jest.fn().mockResolvedValue(undefined),
  wait: jest.fn().mockResolvedValue(undefined),
});

beforeEach(() => jest.resetAllMocks());

describe('finishAddedOrder', () => {
  it('상자가 생길 때까지 기다려 보류하고 상품마다 나눈다', async () => {
    batch
      .mockResolvedValueOnce(work(null, []))
      .mockResolvedValueOnce(work('fo', [box('a', ['1', '2', '3'])]))
      .mockResolvedValueOnce(work('fo', [box('a', ['1', '2', '3'])]))
      .mockResolvedValueOnce(
        work('fo', [box('a', ['1', '2']), box('b', ['3'])])
      )
      .mockResolvedValueOnce(
        work('fo', [box('a', ['1']), box('b', ['3']), box('c', ['2'])])
      );
    preview.mockResolvedValue({
      blocked: null,
      nothingToChange: false,
      token: 't',
    } as unknown as Awaited<ReturnType<typeof preview>>);
    const c = commands();

    await finishAddedOrder('so', { separate: true, hold: true }, c);

    expect(
      c.split.mock.calls.map(([r]) => r.data.moves[0].shipmentLineId)
    ).toEqual(['a-3', 'a-2']);
    expect(c.changeTier).toHaveBeenCalledTimes(1);
  });

  it('상자가 끝내 안 생기면 까닭을 던지고 아무것도 바꾸지 않는다', async () => {
    batch.mockResolvedValue(work(null, []));
    const c = commands();

    await expect(
      finishAddedOrder('so', { separate: true, hold: true }, c)
    ).rejects.toThrow('출고 상자');
    expect(c.split).not.toHaveBeenCalled();
    expect(c.changeTier).not.toHaveBeenCalled();
  });

  it('묶음하고 보류하지 않으면 아무것도 부르지 않는다', async () => {
    const c = commands();

    await finishAddedOrder('so', { separate: false, hold: false }, c);

    expect(batch).not.toHaveBeenCalled();
  });

  it('나누기가 실패해도 보류는 되어 있고 까닭을 던진다', async () => {
    batch.mockResolvedValue(work('fo', [box('a', ['1', '2'])]));
    preview.mockResolvedValue({
      blocked: null,
      nothingToChange: false,
      token: 't',
    } as unknown as Awaited<ReturnType<typeof preview>>);
    const c = commands();
    c.split.mockRejectedValue(new Error('응답 유실'));

    await expect(
      finishAddedOrder('so', { separate: true, hold: true }, c)
    ).rejects.toThrow('상자 나누기 : 응답 유실');
    expect(c.changeTier).toHaveBeenCalledTimes(1);
  });
});

describe('findAddedOrderId', () => {
  const payload = {
    channelOrderId: '추가-1',
    salesChannel: '3pl',
    shippingAddress: { recipientName: '받는 분', roadAddress: '예시 주소' },
    totalAmount: 100,
    memo: 'm',
    lines: [{ variantId: 'v', quantity: 1 }],
  } as unknown as CreateSalesOrderDto;

  it('내용까지 같은 주문만 우리가 저장한 것으로 본다', async () => {
    const list = jest.mocked(orders.salesOrders.searchSalesOrders);
    const detail = jest.mocked(orders.salesOrders.getSalesOrderForCopy);
    const found = { ...payload, id: 'so' };

    list.mockResolvedValue({ data: [found] } as unknown as Awaited<
      ReturnType<typeof list>
    >);
    detail.mockResolvedValueOnce({
      order: found,
      masked: false,
    } as unknown as Awaited<ReturnType<typeof detail>>);
    expect(await findAddedOrderId(payload)).toBe('so');
    expect(orders.salesOrders.getSalesOrders).not.toHaveBeenCalled();

    detail.mockResolvedValueOnce({
      order: {
        ...found,
        shippingAddress: { recipientName: '받는 분', roadAddress: '다른 주소' },
      },
      masked: false,
    } as unknown as Awaited<ReturnType<typeof detail>>);
    expect(await findAddedOrderId(payload)).toBeNull();

    // 가려진 주문은 직접 적은 번호면 믿지 않는다
    detail.mockResolvedValueOnce({
      order: found,
      masked: true,
    } as unknown as Awaited<ReturnType<typeof detail>>);
    expect(await findAddedOrderId(payload)).toBeNull();

    detail.mockResolvedValueOnce({
      order: found,
      masked: true,
    } as unknown as Awaited<ReturnType<typeof detail>>);
    expect(await findAddedOrderId(payload, true)).toBe('so');

    detail.mockResolvedValueOnce({
      order: { ...found, totalAmount: 999 },
      masked: false,
    } as unknown as Awaited<ReturnType<typeof detail>>);
    expect(await findAddedOrderId(payload)).toBeNull();
  });

  it('판매처 주문은 판매처 id 를 붙인 번호로 찾는다', async () => {
    const list = jest.mocked(orders.salesOrders.searchSalesOrders);
    const detail = jest.mocked(orders.salesOrders.getSalesOrderForCopy);
    const found = { ...payload, id: 'so', channelOrderId: 'vendor:추가-1' };

    list.mockResolvedValue({
      data: [{ ...found, id: 'other', channelOrderId: '추가-1' }, found],
    } as unknown as Awaited<ReturnType<typeof list>>);
    detail.mockResolvedValue({
      order: found,
      masked: false,
    } as unknown as Awaited<ReturnType<typeof detail>>);

    expect(
      await findAddedOrderId({ ...payload, manualVendorId: 'vendor' })
    ).toBe('so');
    expect(list.mock.calls[0][0].keyword).toBe('vendor:추가-1');
    expect(detail).toHaveBeenCalledWith('so');
  });
});
