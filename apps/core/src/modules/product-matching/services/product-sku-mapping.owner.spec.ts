jest.mock('../../catalog/core/products/services/draft-owner', () => ({
  assertDraftOnlyVariantsEditor: jest.fn().mockResolvedValue(undefined),
}));

import { assertDraftOnlyVariantsEditor } from '../../catalog/core/products/services/draft-owner';
import { productVariants } from '../../catalog/schema/catalog.schema';
import { createModel3dProjectionStub } from './__fixtures__/model3d-projection.stub';
import { ProductSkuMappingService } from './product-sku-mapping.service';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const SKU = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function setup() {
  const tx = {
    execute: jest.fn(async () => []),
    select: jest.fn(() => ({
      from: (table: unknown) => ({ where: async () => (table === productVariants ? [{ id: VARIANT }] : []) }),
    })),
    insert: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
  };
  const service: ProductSkuMappingService = Reflect.construct(ProductSkuMappingService, [
    { run: (fn: (trx: unknown) => unknown) => fn(tx) },
    { recalculateAndPublishForVariants: jest.fn() },
    { wakeBacklogsWaitingForVariant: jest.fn() },
    { reserveNewSkuNames: jest.fn(), resolve: jest.fn() },
    createModel3dProjectionStub(),
  ]);

  return { service, tx };
}

describe('ProductSkuMappingService.upsertMany 작성자', () => {
  const dto = { items: [{ variantId: VARIANT, links: [{ skuId: SKU, quantity: 1 }], policy: {} }] };

  it('화면에서 온 묶음 저장은 잠근 뒤 고치는 사람을 넘겨 드래프트에만 있는 옵션의 작성자를 본다', async () => {
    const { service, tx } = setup();
    jest.mocked(assertDraftOnlyVariantsEditor).mockRejectedValueOnce(new Error('다른 직원이 작성하던 상품입니다'));

    await expect(service.upsertMany(dto, undefined, 'former')).rejects.toThrow('다른 직원이 작성하던 상품입니다');

    expect(assertDraftOnlyVariantsEditor).toHaveBeenCalledWith(tx, [VARIANT], 'former');
    expect(tx.execute).toHaveBeenCalled();
    expect(tx.insert).not.toHaveBeenCalled();
    expect(tx.update).not.toHaveBeenCalled();
    expect(tx.delete).not.toHaveBeenCalled();
  });

  it('내부 작업은 고치는 사람 없이 부른다', async () => {
    const { service } = setup();
    jest.mocked(assertDraftOnlyVariantsEditor).mockClear().mockRejectedValueOnce(new Error('stop after the check'));

    await expect(service.upsertMany(dto)).rejects.toThrow('stop after the check');

    expect(assertDraftOnlyVariantsEditor).toHaveBeenCalledWith(expect.anything(), [VARIANT], undefined);
  });
});
