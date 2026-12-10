import { ProductEventsConsumer } from './product-events.consumer';
import { ProductIndexService } from './product-index.service';

function makePayload(snapshotOverrides: Record<string, unknown> = {}) {
  return {
    masterId: '550e8400-e29b-41d4-a716-446655440000',
    versionId: 'v1',
    changeReason: 'published',
    changedAt: '2026-12-10T00:00:00.000Z',
    snapshot: {
      name: '추가 상품',
      variants: [],
      isVisibleToMembersOnly: false,
      ...snapshotOverrides,
    },
  } as never;
}

describe('ProductEventsConsumer', () => {
  let productIndexService: { upsertProduct: jest.Mock; deleteProduct: jest.Mock };
  let consumer: ProductEventsConsumer;

  beforeEach(() => {
    productIndexService = { upsertProduct: jest.fn().mockResolvedValue(undefined), deleteProduct: jest.fn() };
    consumer = new ProductEventsConsumer(productIndexService as unknown as ProductIndexService);
  });

  it('indexes is_addon_only', async () => {
    await consumer.onProductMasterActiveVersionChanged({ messageId: 'm1' } as never, makePayload({ isAddonOnly: true }));

    expect(productIndexService.upsertProduct.mock.calls[0][1]).toMatchObject({ is_addon_only: true });
  });

  it('indexes is_addon_only as false when the snapshot omits it', async () => {
    await consumer.onProductMasterActiveVersionChanged({ messageId: 'm1' } as never, makePayload());

    expect(productIndexService.upsertProduct.mock.calls[0][1]).toMatchObject({ is_addon_only: false });
  });
});
