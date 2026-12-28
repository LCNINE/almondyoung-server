import {
  createSavedState,
  planVersion,
  toEditorBasics,
} from '../lib/save-plan';
import { loadedFixture, versionFixture } from '../lib/version.fixture';
import { findOverlap } from './editor-diff';
import { followDraft, toEditorDraft, toEditorForm } from './editor-draft';
import { addValues, removeValue } from './option-edits';

describe('toEditorDraft', () => {
  it('열기만 하면 서버 값과 같은 기본 정보를 만든다', () => {
    const loaded = loadedFixture();
    const form = toEditorForm(toEditorDraft(loaded));

    expect(form.basics).toEqual(toEditorBasics(loaded.version));
  });

  it.each([
    ['대표가 없는', ['a', 'b'], -1],
    ['같은 사진이 두 번 있는', ['a', 'b', 'a', 'b'], 0],
  ])('%s 상품은 다른 칸을 고쳐도 사진을 보내지 않는다', (_, ids, primary) => {
    const version = versionFixture({
      images: ids.map((fileId, index) => ({
        id: `image-${index}`,
        fileId,
        isPrimary: index === primary,
        sortOrder: index,
      })),
    });
    const loaded = loadedFixture({ version });
    const draft = toEditorDraft(loaded);
    const saved = createSavedState(loaded);
    const info = { ...draft.info, name: '새 이름' };

    expect(planVersion(toEditorForm({ ...draft, info }), saved)).toEqual({
      name: '새 이름',
    });
    expect(
      planVersion(toEditorForm({ ...draft, photos: ['a'] }), saved)
    ).toEqual({ thumbnailFileId: 'a', additionalImageFileIds: [] });
  });

  it('품목마다 가격과 재고 연결을 옮긴다', () => {
    const { rows } = toEditorDraft(loadedFixture());

    expect(rows).toHaveLength(2);
    expect(rows[1]).toMatchObject({
      variantId: 'var-2',
      label: '값2',
      price: 2000,
      membershipPrice: null,
      sku: { id: 'sku-var-2', name: '재고' },
      bundle: null,
      quantityPerSale: 2,
      saleMode: 'stock',
      active: true,
    });
  });

  it('재고가 둘 이상이면 묶음으로 둔다', () => {
    const loaded = loadedFixture();
    const [first] = loaded.matchings ?? [];

    if (!first?.matching) {
      throw new Error('fixture has no matching');
    }

    first.matching.links = [
      { skuId: 's1', skuName: '붓', quantity: 1 },
      { skuId: 's2', quantity: 3 },
    ];

    expect(toEditorDraft(loaded).rows[0]).toMatchObject({
      sku: null,
      quantityPerSale: 1,
      bundle: [
        { skuId: 's1', name: '붓', quantity: 1 },
        { skuId: 's2', name: '', quantity: 3 },
      ],
    });
  });

  it('옵션이 없는 상품은 한 줄이다', () => {
    const version = versionFixture({ optionGroups: [] });
    version.variants = [{ ...version.variants[0], optionValues: [] }];

    const { rows } = toEditorDraft(loadedFixture({ version }));

    expect(rows).toMatchObject([{ key: 'single', variantId: 'var-1' }]);
  });

  it('권한이 없어 못 읽은 가격과 재고는 비워 둔다', () => {
    const { rows } = toEditorDraft(
      loadedFixture({ rules: null, matchings: null })
    );

    expect(rows[0]).toMatchObject({ price: null, sku: null });
  });
});

describe('followDraft', () => {
  const opened = loadedFixture();
  const [group] = opened.version.optionGroups;
  const [variant] = opened.version.variants;
  const withValues = (ids: string[]) =>
    loadedFixture({
      version: versionFixture({
        optionGroups: [
          {
            ...group,
            values: ids.map((id, index) => ({
              ...group.values[0],
              id,
              displayName: `값${id.slice(2)}`,
              sortOrder: index + 1,
            })),
          },
        ],
        variants: ids.map((id) => ({
          ...variant,
          id: `var-${id.slice(2)}`,
          optionValues: [{ id, optionGroupId: group.id }],
        })),
      }),
    });
  const labels = ({ rows }: ReturnType<typeof toEditorDraft>) =>
    rows.map(({ label, variantId, price }) => [label, variantId, price]);

  it('다른 직원이 더하거나 지운 옵션을 따르고, 내가 더한 옵션은 남긴다', () => {
    const start = toEditorDraft(opened);
    const mine = { ...start, ...addValues(start, 'existing-g-1', ['그린']) };

    expect(
      labels(followDraft(mine, opened, withValues(['v-1', 'v-3'])))
    ).toEqual(
      expect.arrayContaining([
        ['값1', 'var-1', 1000],
        ['값3', 'var-3', 2000],
        ['그린', null, null],
      ])
    );
    expect(
      followDraft(mine, opened, withValues(['v-1', 'v-3'])).rows
    ).toHaveLength(3);
  });

  it('내가 지운 옵션은 다시 살리지 않는다', () => {
    const start = toEditorDraft(opened);
    const mine = {
      ...start,
      ...removeValue(start, 'existing-g-1', 'existing-v-1'),
    };

    expect(
      labels(followDraft(mine, opened, withValues(['v-1', 'v-2'])))
    ).toEqual([['값2', 'var-2', 2000]]);
  });

  it('내가 고친 옵션을 다른 직원이 지웠으면 저장하지 못했다고 알린다', () => {
    const start = toEditorDraft(opened);
    const mine = {
      ...start,
      rows: start.rows.map((row) => ({ ...row, price: 1500 })),
    };
    const fresh = withValues(['v-1']);
    const merged = followDraft(mine, opened, fresh);

    expect(findOverlap(opened, fresh, mine, merged)).toEqual({
      overwritten: [],
      lost: ['값2'],
    });
  });

  it('바뀐 것이 없으면 줄을 그대로 둔다', () => {
    const start = toEditorDraft(opened);

    expect(followDraft(start, opened, loadedFixture())).toEqual(start);
  });
});
