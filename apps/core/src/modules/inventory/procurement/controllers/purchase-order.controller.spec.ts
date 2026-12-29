import { PurchaseOrderController } from './purchase-order.controller';

describe('PurchaseOrderController.cancelReceiptLine', () => {
  it('옛 계약의 요청이어도 로그인한 사람을 넘긴다', async () => {
    const cancelReceiptLine = jest.fn();
    const args = [{ cancelReceiptLine }, {}] as unknown as ConstructorParameters<typeof PurchaseOrderController>;
    const dto = { idempotencyKey: 'key' };

    await new PurchaseOrderController(...args).cancelReceiptLine('line', dto, { userId: 'user' });

    expect(cancelReceiptLine).toHaveBeenCalledWith('line', dto, undefined, 'user');
  });
});
