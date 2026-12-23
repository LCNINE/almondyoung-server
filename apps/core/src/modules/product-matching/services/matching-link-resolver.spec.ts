import { MatchingLinkResolver } from './matching-link-resolver';
import { SkuCreationSource } from '../../inventory/sku-catalog/dto/create-sku.dto';

const EXISTING = '44444444-4444-4444-4444-444444444444';

function makeResolver() {
  let seq = 0;
  const order: string[] = [];
  const skuCatalogService = {
    reserveNames: jest.fn().mockResolvedValue(undefined),
    create: jest.fn(),
    createBare: jest.fn(async (dto: { name: string; source?: SkuCreationSource }) => {
      order.push(dto.name);
      seq += 1;

      return { id: `created-${seq}`, name: dto.name, code: `P0000${seq}` };
    }),
  };
  return { resolver: new MatchingLinkResolver(skuCatalogService as never), skuCatalogService, order };
}

describe('MatchingLinkResolver', () => {
  const trx = { marker: 'tx' } as never;

  it('passes an existing SKU reference through with its quantity', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    const result = await resolver.resolve([{ skuId: EXISTING, quantity: 2 }], trx);

    expect(result).toEqual([{ skuId: EXISTING, quantity: 2 }]);
    expect(skuCatalogService.createBare).not.toHaveBeenCalled();
  });

  it('creates a SKU on the caller transaction and returns its id', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    const result = await resolver.resolve([{ newSku: { name: 'S / 검정' } as never, quantity: 3 }], trx);

    expect(result).toEqual([{ skuId: 'created-1', quantity: 3 }]);
    expect(skuCatalogService.createBare).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'S / 검정', source: SkuCreationSource.AUTO_MATCHING }),
      trx,
      { nameReserved: true },
    );
  });

  it('forces source=auto_matching even when the caller supplies another', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    await resolver.resolve([{ newSku: { name: 'X', source: SkuCreationSource.MANUAL_ENTRY } as never }], trx);

    expect(skuCatalogService.createBare.mock.calls[0][0].source).toBe(SkuCreationSource.AUTO_MATCHING);
  });

  it('preserves input order and creates sequentially', async () => {
    const { resolver, order } = makeResolver();

    const result = await resolver.resolve(
      [{ newSku: { name: 'a' } as never }, { skuId: EXISTING, quantity: 5 }, { newSku: { name: 'b' } as never }],
      trx,
    );

    expect(result).toEqual([
      { skuId: 'created-1', quantity: 1 },
      { skuId: EXISTING, quantity: 5 },
      { skuId: 'created-2', quantity: 1 },
    ]);
    expect(order).toEqual(['a', 'b']);
  });

  it('checks every new name once before creating the first', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    await resolver.resolve([{ newSku: { name: 'a' } }, { skuId: EXISTING }, { newSku: { name: 'b' } }], trx);

    expect(skuCatalogService.reserveNames.mock.calls).toEqual([[[{ name: 'a' }, { name: 'b' }], trx, undefined]]);
    expect(skuCatalogService.reserveNames.mock.invocationCallOrder[0]).toBeLessThan(
      skuCatalogService.createBare.mock.invocationCallOrder[0],
    );
  });

  it('creates nothing when a new name is refused', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    skuCatalogService.reserveNames.mockRejectedValueOnce(new Error('refused'));

    await expect(resolver.resolve([{ newSku: { name: 'a' } }], trx)).rejects.toThrow('refused');
    expect(skuCatalogService.createBare).not.toHaveBeenCalled();
  });

  it('does not check names the caller already reserved', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    await resolver.resolve([{ newSku: { name: 'a' } }], trx, { namesReserved: true });

    expect(skuCatalogService.reserveNames).not.toHaveBeenCalled();
    expect(skuCatalogService.createBare).toHaveBeenCalledTimes(1);
  });

  it('defaults and normalizes quantity', async () => {
    const { resolver } = makeResolver();

    const result = await resolver.resolve(
      [{ skuId: EXISTING }, { skuId: EXISTING, quantity: 2.7 }, { skuId: EXISTING, quantity: 0 }],
      trx,
    );

    expect(result.map((m) => m.quantity)).toEqual([1, 2, 1]);
  });

  it('returns an empty list for no links', async () => {
    const { resolver } = makeResolver();
    expect(await resolver.resolve([], trx)).toEqual([]);
  });

  it('연결 없이 재고만 만들 때는 전체 조회 없이 id, 이름, 코드만 돌려준다', async () => {
    const { resolver, skuCatalogService } = makeResolver();

    await expect(resolver.createStock({ name: '새 재고', holderId: EXISTING }, trx)).resolves.toEqual({
      skuId: 'created-1',
      skuName: '새 재고',
      skuCode: 'P00001',
    });
    expect(skuCatalogService.create).not.toHaveBeenCalled();
    expect(skuCatalogService.createBare).toHaveBeenCalledWith(
      { name: '새 재고', holderId: EXISTING, source: SkuCreationSource.AUTO_MATCHING },
      trx,
      { nameReserved: true },
    );
  });

  it('화면이 정한 번호와 옵션을 재고 만들기에 그대로 넘긴다', async () => {
    const { resolver, skuCatalogService } = makeResolver();
    const newSku = { id: EXISTING, name: '새 재고' };

    await resolver.resolve([{ newSku }], trx, { variantId: 'variant-1' });

    expect(skuCatalogService.reserveNames).toHaveBeenCalledWith([newSku], trx, undefined);
    expect(skuCatalogService.createBare).toHaveBeenCalledWith(
      { ...newSku, source: SkuCreationSource.AUTO_MATCHING },
      trx,
      { nameReserved: true, forVariantId: 'variant-1' },
    );
  });
});
