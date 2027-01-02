jest.mock('../../catalog/core/products/services/draft-owner', () => ({
  lockMastersOfVariants: jest.fn().mockResolvedValue(undefined),
  assertDraftOnlyVariantsEditor: jest.fn().mockResolvedValue(undefined),
}));

import { VariantAssetLinkService } from './variant-asset-link.service';
import { productVariantDigitalAssetLinks } from '../schema/library.schema';
import { assertDraftOnlyVariantsEditor, lockMastersOfVariants } from '../../catalog/core/products/services/draft-owner';

/**
 * CoW cascading 및 publish-time inheritance 의 데이터 변환 로직 단위 테스트.
 *
 * 실제 DB 호출은 fake tx 로 흉내내고, 어떤 row 가 어떤 query 로 insert/select 되는지 확인한다.
 */
describe('VariantAssetLinkService — CoW + publish 인계 (docs/adr/0004)', () => {
  function makeFakeTx(initialLinks: Array<{ variantId: string; assetId: string }>) {
    const inserted: Array<{ table: any; values: any }> = [];
    const links = [...initialLinks];

    const selectChain = (rows: any[]) => ({
      from: () => ({
        where: () => rows,
      }),
    });

    const tx: any = {
      select: (cols?: any) => {
        return {
          from: (_t: any) => ({
            where: (_w: any) => {
              // The clone path queries assetId by variantId; inherit queries variantId+assetId
              // We expose a simple "return everything matched in initialLinks for variants" function.
              if (cols && 'assetId' in cols && !('variantId' in cols)) {
                return links.map((l) => ({ assetId: l.assetId }));
              }
              if (cols && 'variantId' in cols && 'assetId' in cols) {
                return links.map((l) => ({ variantId: l.variantId, assetId: l.assetId }));
              }
              return links;
            },
          }),
        };
      },
      insert: (table: any) => ({
        values: (vals: any) => ({
          onConflictDoNothing: () => {
            inserted.push({ table, values: vals });
            return Promise.resolve();
          },
          // when no onConflict chained
          then: (resolve: any) => {
            inserted.push({ table, values: vals });
            resolve();
          },
        }),
      }),
      delete: () => ({ where: () => Promise.resolve() }),
      update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
    };

    // Attach a Promise-then to .insert(...).values(...) so `await tx.insert().values()` works
    // when caller doesn't chain onConflictDoNothing.
    return { tx, inserted };
  }

  function makeService(): VariantAssetLinkService {
    // bypass DI; we only call the static-ish tx methods that don't touch this.db
    const fakeDb: any = { db: {} };
    return new VariantAssetLinkService(fakeDb);
  }

  it('cloneLinksForVariant — source 의 모든 assetId 를 target variantId 로 복제', async () => {
    const service = makeService();
    const { tx, inserted } = makeFakeTx([
      { variantId: 'v-old', assetId: 'a-1' },
      { variantId: 'v-old', assetId: 'a-2' },
    ]);

    await service.cloneLinksForVariant('v-old', 'v-new', tx);

    expect(inserted).toHaveLength(1);
    expect(inserted[0].table).toBe(productVariantDigitalAssetLinks);
    expect(inserted[0].values).toEqual([
      { variantId: 'v-new', assetId: 'a-1' },
      { variantId: 'v-new', assetId: 'a-2' },
    ]);
  });

  it('cloneLinksForVariant — source 가 매칭 없으면 no-op (insert 호출 안 함)', async () => {
    const service = makeService();
    const { tx, inserted } = makeFakeTx([]);

    await service.cloneLinksForVariant('v-old', 'v-new', tx);

    expect(inserted).toHaveLength(0);
  });

  it('inheritLinksFromTwins — 옵션 조합 일치 시 이전 variant 의 asset 매칭을 새 variant 로 인계', async () => {
    const service = makeService();
    const { tx, inserted } = makeFakeTx([
      { variantId: 'prev-twin', assetId: 'a-1' },
      { variantId: 'prev-twin', assetId: 'a-2' },
    ]);

    const inheritedCount = await service.inheritLinksFromTwins(
      [{ newVariantId: 'new-1', previousVariantId: 'prev-twin' }],
      tx,
    );

    expect(inheritedCount).toBe(1);
    expect(inserted).toHaveLength(1);
    expect(inserted[0].values).toEqual([
      { variantId: 'new-1', assetId: 'a-1' },
      { variantId: 'new-1', assetId: 'a-2' },
    ]);
  });

  it('inheritLinksFromTwins — 이전 variant 가 매칭 없으면 그 plan 항목은 건너뛰고 inherited 카운트에서 제외', async () => {
    const service = makeService();
    const { tx, inserted } = makeFakeTx([]);

    const inheritedCount = await service.inheritLinksFromTwins(
      [{ newVariantId: 'new-1', previousVariantId: 'prev-twin-no-links' }],
      tx,
    );

    expect(inheritedCount).toBe(0);
    expect(inserted).toHaveLength(0);
  });

  it('inheritLinksFromTwins — plan 이 빈 배열이면 즉시 0 반환', async () => {
    const service = makeService();
    const { tx, inserted } = makeFakeTx([{ variantId: 'x', assetId: 'a' }]);

    const inheritedCount = await service.inheritLinksFromTwins([], tx);

    expect(inheritedCount).toBe(0);
    expect(inserted).toHaveLength(0);
  });
});

describe('VariantAssetLinkService 자산 연결 바꾸기', () => {
  function prepare() {
    const order: string[] = [];
    const tx = {
      select: jest.fn(() => ({ from: () => ({ where: async () => [{ id: 'a-1', deletedAt: null }] }) })),
      delete: jest.fn(() => ({ where: async () => void order.push('write') })),
      insert: jest.fn(() => ({
        values: () => {
          order.push('write');

          return Object.assign(Promise.resolve(), { onConflictDoNothing: async () => undefined });
        },
      })),
    };
    const service: VariantAssetLinkService = Reflect.construct(VariantAssetLinkService, [
      { run: (fn: (trx: unknown) => unknown) => fn(tx) },
    ]);

    jest
      .mocked(lockMastersOfVariants)
      .mockReset()
      .mockImplementation(async () => void order.push('lockMaster'));
    jest
      .mocked(assertDraftOnlyVariantsEditor)
      .mockReset()
      .mockImplementation(async () => void order.push('owner'));

    return { service, order, tx };
  }

  it.each([
    [
      '전체 교체',
      (service: VariantAssetLinkService) => service.setLinksForVariant('v-1', ['a-1'], 'op', undefined, 'me'),
    ],
    ['하나 추가', (service: VariantAssetLinkService) => service.addLink('v-1', 'a-1', 'op', undefined, 'me')],
    ['하나 해제', (service: VariantAssetLinkService) => service.removeLink('v-1', 'a-1', undefined, 'me')],
  ])('%s: 옵션이 든 상품을 잠그고 작성자를 본 뒤에 쓴다', async (_name, change) => {
    const { service, order } = prepare();

    await change(service);

    expect(order.slice(0, 3)).toEqual(['lockMaster', 'owner', 'write']);
    expect(lockMastersOfVariants).toHaveBeenCalledWith(expect.anything(), ['v-1']);
    expect(assertDraftOnlyVariantsEditor).toHaveBeenCalledWith(expect.anything(), ['v-1'], 'me');
  });

  it('다른 직원의 드래프트에만 있는 옵션이면 쓰지 않는다', async () => {
    const { service, tx } = prepare();
    jest.mocked(assertDraftOnlyVariantsEditor).mockRejectedValue(new Error('다른 직원이 작성하던 상품입니다'));

    await expect(service.setLinksForVariant('v-1', [], 'op', undefined, 'former')).rejects.toThrow(
      '다른 직원이 작성하던 상품입니다',
    );
    expect(tx.delete).not.toHaveBeenCalled();
  });
});
