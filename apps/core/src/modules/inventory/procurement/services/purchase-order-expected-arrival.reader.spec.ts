import { resolveUsualShelves } from '../../core/services/usual-shelf';
import { PurchaseOrderExpectedArrivalReader } from './purchase-order-expected-arrival.reader';

jest.mock('../../core/services/usual-shelf', () => ({
  ...jest.requireActual<object>('../../core/services/usual-shelf'),
  resolveUsualShelves: jest.fn(),
}));
jest.mock('../../sku-catalog/services/sku-image-files', () => ({
  readSkuImageFileIds: jest.fn().mockResolvedValue(new Map()),
}));
jest.mock('../../sku-catalog/services/sku-primary-barcode', () => ({
  readPrimaryBarcodes: jest.fn().mockResolvedValue(new Map()),
}));

describe('PurchaseOrderExpectedArrivalReader.listByWarehouse', () => {
  it('입고·적치와 같은 판정으로 정해진 선반을 보이고, 등록되지 않은 글자는 없는 것으로 둔다', async () => {
    jest.mocked(resolveUsualShelves).mockResolvedValue(
      new Map([
        ['s-1', { id: 'shelf', code: 'Z-02-09', canRemember: false }],
        ['s-2', { id: null, code: '옛 창고', canRemember: true }],
      ]),
    );
    const line = {
      poId: 'po',
      type: 'domestic',
      supplierId: null,
      supplierName: null,
      skuName: '상품',
      skuCode: 'CODE',
      orderedQty: 3,
      receivedQty: 1,
      outstandingQty: 2,
      expectedArrival: null,
    };
    const query = {
      innerJoin: () => query,
      leftJoin: () => query,
      where: () => query,
      orderBy: () => Promise.resolve(['s-1', 's-2', 's-3'].map((skuId) => ({ ...line, skuId }))),
    };
    const trx = { select: () => ({ from: () => query }) };
    const reader = new PurchaseOrderExpectedArrivalReader({
      run: (fn: (tx: unknown) => unknown) => fn(trx),
    } as never);

    const [order] = await reader.listByWarehouse('warehouse');

    expect(order.lines.map((row) => row.usualLocationCode)).toEqual(['Z-02-09', null, null]);
    expect(resolveUsualShelves).toHaveBeenCalledWith(trx, ['s-1', 's-2', 's-3'], 'warehouse');
  });
});
