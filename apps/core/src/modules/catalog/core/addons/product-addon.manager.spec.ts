import { BadRequestError, NotFoundError } from '@app/shared';
import { ProductAddonManager } from './product-addon.manager';
import { ProductAddonReader } from './product-addon.reader';
import { lockProductMasters } from '../products/services/product-master-lock';

jest.mock('../products/services/product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));

const MASTER = 'master-1';
const VERSION = 'version-1';
const LINKED = 'master-2';

function setup(versionRow: { masterId: string; status: string } | undefined = { masterId: MASTER, status: 'draft' }) {
  const set = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
  const trx = {
    execute: jest.fn().mockResolvedValue(undefined),
    select: jest.fn().mockReturnValue({
      from: jest.fn().mockReturnValue({
        where: jest.fn().mockReturnValue({ limit: jest.fn().mockResolvedValue(versionRow ? [versionRow] : []) }),
      }),
    }),
    update: jest.fn().mockReturnValue({ set }),
  };
  const dbService = { run: jest.fn((fn: (t: unknown) => unknown, tx?: unknown) => fn(tx ?? trx)) };
  const reader = {
    findActiveVariant: jest.fn().mockResolvedValue({ versionId: 'v-linked' }),
    activeAddonsOf: jest.fn().mockResolvedValue(new Map()),
    isAddonOfAnother: jest.fn().mockResolvedValue(false),
    describeVariant: jest.fn().mockResolvedValue(null),
    versionsLinking: jest.fn().mockResolvedValue([]),
  };
  const manager = new ProductAddonManager(dbService as never, reader as unknown as ProductAddonReader);

  return { manager, reader, trx, set };
}

describe('ProductAddonManager', () => {
  it("rejects a variant that is not in the linked master's active version", async () => {
    const { manager, reader, trx } = setup();
    reader.findActiveVariant.mockResolvedValue(null);

    await expect(
      manager.assertValid(MASTER, [{ masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('names the linked product and option when the variant is gone', async () => {
    const { manager, reader, trx } = setup();
    reader.findActiveVariant.mockResolvedValue(null);
    reader.describeVariant.mockResolvedValue({ productName: '선물 포장', optionText: '대형' });

    await expect(
      manager.assertValid(MASTER, [{ masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toThrow('선물 포장 대형');
  });

  it('names the ids when the variant cannot be described', async () => {
    const { manager, reader, trx } = setup();
    reader.findActiveVariant.mockResolvedValue(null);

    await expect(
      manager.assertValid(MASTER, [{ masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toThrow(`상품 ${LINKED}, 품목 v1`);
  });

  describe('remapLinkedVariants', () => {
    const linked = (versionId: string, masterId: string, status: string, addons: object[]) => ({
      versionId,
      masterId,
      status,
      addons,
    });

    it('rewrites only entries of the renamed master in active and draft versions and reports changed active masters', async () => {
      const { manager, reader, trx, set } = setup();
      const rows = [
        linked('a-active', 'master-a', 'active', [
          { masterId: LINKED, variantId: 'old-1', label: null, sortOrder: 0 },
          { masterId: 'master-x', variantId: 'old-1', label: null, sortOrder: 1 },
        ]),
        linked('a-draft', 'master-a', 'draft', [{ masterId: LINKED, variantId: 'old-1', label: '포장', sortOrder: 0 }]),
        linked('c-active', 'master-c', 'active', [{ masterId: LINKED, variantId: 'kept', label: null, sortOrder: 0 }]),
      ];
      reader.versionsLinking.mockResolvedValue(rows);
      jest.mocked(lockProductMasters).mockClear();

      const changed = await manager.remapLinkedVariants(LINKED, new Map([['old-1', 'new-1']]), trx as never);

      expect(changed).toEqual(['master-a']);
      expect(set).toHaveBeenCalledTimes(2);
      expect(set).toHaveBeenNthCalledWith(1, {
        addons: [
          { masterId: LINKED, variantId: 'new-1', label: null, sortOrder: 0 },
          { masterId: 'master-x', variantId: 'old-1', label: null, sortOrder: 1 },
        ],
      });
      expect(set).toHaveBeenNthCalledWith(2, {
        addons: [{ masterId: LINKED, variantId: 'new-1', label: '포장', sortOrder: 0 }],
      });
      expect(trx.execute).toHaveBeenCalledTimes(1);
      expect(lockProductMasters).not.toHaveBeenCalled();
    });

    it('does nothing without renames or linking versions', async () => {
      const { manager, reader, trx, set } = setup();

      await expect(manager.remapLinkedVariants(LINKED, new Map(), trx as never)).resolves.toEqual([]);
      expect(reader.versionsLinking).not.toHaveBeenCalled();

      await expect(manager.remapLinkedVariants(LINKED, new Map([['a', 'b']]), trx as never)).resolves.toEqual([]);
      expect(set).not.toHaveBeenCalled();
    });
  });

  it('rejects linking the product to itself', async () => {
    const { manager, trx } = setup();

    await expect(
      manager.assertValid(MASTER, [{ masterId: MASTER, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('rejects linking a product that has its own addons', async () => {
    const { manager, reader, trx } = setup();
    reader.activeAddonsOf.mockResolvedValue(
      new Map([[LINKED, [{ masterId: 'master-3', variantId: 'v9', label: null, sortOrder: 0 }]]]),
    );

    await expect(
      manager.assertValid(MASTER, [{ masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it("rejects adding addons when this product is another product's addon", async () => {
    const { manager, reader, trx } = setup();
    reader.isAddonOfAnother.mockResolvedValue(true);

    await expect(
      manager.assertValid(MASTER, [{ masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 }], trx as never),
    ).rejects.toBeInstanceOf(BadRequestError);
    await expect(manager.assertValid(MASTER, [], trx as never)).resolves.toBeUndefined();
  });

  it('rejects duplicate variantId', async () => {
    const { manager, trx } = setup();

    await expect(
      manager.assertValid(
        MASTER,
        [
          { masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 },
          { masterId: LINKED, variantId: 'v1', label: null, sortOrder: 1 },
        ],
        trx as never,
      ),
    ).rejects.toBeInstanceOf(BadRequestError);
  });

  it('replaceForDraft stores sortOrder by array index and trims empty label to null', async () => {
    const { manager, set } = setup();

    await manager.replaceForDraft(MASTER, VERSION, [
      { masterId: LINKED, variantId: 'v1', label: '  ' },
      { masterId: LINKED, variantId: 'v2', label: ' 선물 포장 ' },
    ]);

    expect(set).toHaveBeenCalledWith(
      expect.objectContaining({
        addons: [
          { masterId: LINKED, variantId: 'v1', label: null, sortOrder: 0 },
          { masterId: LINKED, variantId: 'v2', label: '선물 포장', sortOrder: 1 },
        ],
      }),
    );
  });

  it('replaceForDraft takes the addon link lock before the product lock', async () => {
    const { manager, trx } = setup();
    jest.mocked(lockProductMasters).mockClear();

    await manager.replaceForDraft(MASTER, VERSION, []);

    expect(trx.execute.mock.invocationCallOrder[0]).toBeLessThan(
      jest.mocked(lockProductMasters).mock.invocationCallOrder[0],
    );
  });

  it('replaceForDraft rejects a non-draft version', async () => {
    const { manager } = setup({ masterId: MASTER, status: 'active' });

    await expect(manager.replaceForDraft(MASTER, VERSION, [])).rejects.toBeInstanceOf(BadRequestError);
  });

  it('replaceForDraft rejects a version of another master', async () => {
    const { manager } = setup({ masterId: 'other', status: 'draft' });

    await expect(manager.replaceForDraft(MASTER, VERSION, [])).rejects.toBeInstanceOf(NotFoundError);
  });
});
