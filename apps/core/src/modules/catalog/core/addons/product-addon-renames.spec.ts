import { planAddonVariantRenames } from './product-addon-renames';

describe('planAddonVariantRenames', () => {
  it('maps copied-on-write variants to the new id by option combination', () => {
    const renames = planAddonVariantRenames(
      [
        { variantId: 'old-red', optionValueIds: ['red'] },
        { variantId: 'kept-blue', optionValueIds: ['blue'] },
        { variantId: 'old-gone', optionValueIds: ['green'] },
      ],
      [
        { variantId: 'new-red', optionValueIds: ['red'] },
        { variantId: 'kept-blue', optionValueIds: ['blue'] },
      ],
    );

    expect([...renames]).toEqual([['old-red', 'new-red']]);
  });

  it('skips combinations that are not unique on either side', () => {
    const renames = planAddonVariantRenames(
      [
        { variantId: 'old-1', optionValueIds: [] },
        { variantId: 'old-2', optionValueIds: [] },
      ],
      [{ variantId: 'new-1', optionValueIds: [] }],
    );

    expect(renames.size).toBe(0);
  });
});
