import { client } from '../../client';
import { purchaseOrdersClient } from './purchase-orders.client';

jest.mock('@/const', () => ({
  ALMONDYOUNG_API_BASE_URL: 'http://test.invalid',
}));
jest.mock('../../client', () => ({
  client: { post: jest.fn().mockResolvedValue({ data: {} }) },
}));

it('발주 입고 취소는 수량과 화면에서 본 마지막 수정, 창고를 본문에 싣는다', async () => {
  await purchaseOrdersClient.cancelReceiptLine({
    receiptLineId: 'l-1',
    quantity: 7,
    lastEditId: null,
    expectedWarehouseId: 'w-1',
    idempotencyKey: 'key',
  });

  const [url, body] = jest.mocked(client.post).mock.calls[0];

  expect(url).toMatch(/\/receipt-lines\/l-1\/cancel$/);
  expect(body).toEqual({
    idempotencyKey: 'key',
    quantity: 7,
    lastEditId: null,
    expectedWarehouseId: 'w-1',
  });
});
