import { BadRequestError, NotFoundError } from '@app/shared';
import { ProductAddonManager } from './product-addon.manager';
import { ProductAddonReader } from './product-addon.reader';

jest.mock('../products/services/product-master-lock', () => ({ lockProductMasters: jest.fn().mockResolvedValue(undefined) }));

const MASTER = 'master-1';
const VERSION = 'version-1';
const LINKED = 'master-2';

function setup(versionRow: { masterId: string; status: string } | undefined = { masterId: MASTER, status: 'draft' }) {
  const set = jest.fn().mockReturnValue({ where: jest.fn().mockResolvedValue(undefined) });
  const trx = {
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

  it('replaceForDraft rejects a non-draft version', async () => {
    const { manager } = setup({ masterId: MASTER, status: 'active' });

    await expect(manager.replaceForDraft(MASTER, VERSION, [])).rejects.toBeInstanceOf(BadRequestError);
  });

  it('replaceForDraft rejects a version of another master', async () => {
    const { manager } = setup({ masterId: 'other', status: 'draft' });

    await expect(manager.replaceForDraft(MASTER, VERSION, [])).rejects.toBeInstanceOf(NotFoundError);
  });
});
