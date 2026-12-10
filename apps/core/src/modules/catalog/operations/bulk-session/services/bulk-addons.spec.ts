import {
  addonPrefillRows,
  canonicalAddons,
  formatAddons,
  parseCanonicalAddons,
  readAddonRows,
  type AddonRefContext,
  type AddonRefLookup,
} from './bulk-addons';

const RIBBON_ID = '0198f000-0000-7000-8000-0000000000a1';
const BOX_ID = '0198f000-0000-7000-8000-0000000000b1';

const refs = new Map<string, AddonRefLookup>([
  [
    'P-000002',
    {
      masterId: RIBBON_ID,
      variantIdByCombination: new Map([
        ['ov-red', 'v-red'],
        ['ov-blue', 'v-blue'],
      ]),
    },
  ],
  ['BOX-1', { masterId: BOX_ID, variantIdByCombination: new Map([['', 'v-box']]) }],
  ['NEW-1', { error: '같은 파일에서 새로 등록하는 상품은 연결할 수 없습니다.' }],
]);
const ctx: AddonRefContext = { lookup: (ref) => refs.get(ref) };

const row = (rowNumber: number, cells: Record<string, string>) => ({
  linkedProduct: '',
  combination: '',
  label: '',
  sortOrder: '',
  ...cells,
  rowNumber: String(rowNumber),
});

describe('readAddonRows', () => {
  it('parses rows into links ordered by 정렬', () => {
    const result = readAddonRows(
      [
        row(2, { linkedProduct: 'P-000002', combination: 'ov-red', label: '빨간 리본', sortOrder: '2' }),
        row(3, { linkedProduct: 'BOX-1', sortOrder: '1' }),
        row(4, { linkedProduct: 'P-000002', combination: 'ov-blue' }),
      ],
      ctx,
    );

    expect(result).toEqual({
      links: [
        {
          masterRef: 'BOX-1',
          combination: null,
          label: null,
          sortOrder: 0,
          masterId: BOX_ID,
          variantId: 'v-box',
          rowNumber: 3,
        },
        {
          masterRef: 'P-000002',
          combination: 'ov-red',
          label: '빨간 리본',
          sortOrder: 1,
          masterId: RIBBON_ID,
          variantId: 'v-red',
          rowNumber: 2,
        },
        {
          masterRef: 'P-000002',
          combination: 'ov-blue',
          label: null,
          sortOrder: 2,
          masterId: RIBBON_ID,
          variantId: 'v-blue',
          rowNumber: 4,
        },
      ],
    });
  });

  it('a single 없음 row clears links', () => {
    expect(readAddonRows([row(2, { linkedProduct: '없음' })], ctx)).toEqual({ clear: true });
  });

  it('없음 mixed with links is an error with row numbers', () => {
    const result = readAddonRows([row(2, { linkedProduct: '없음' }), row(5, { linkedProduct: 'BOX-1' })], ctx);

    expect(result).toEqual({
      errors: ['2, 5행: 없음 행과 연결 행을 함께 쓸 수 없습니다. 연결을 모두 끊으려면 없음 한 행만 남겨 주세요.'],
    });
  });

  it('unknown 연결상품 or 연결조합 is an error with row numbers', () => {
    const result = readAddonRows(
      [
        row(2, { linkedProduct: 'NOPE' }),
        row(3, { linkedProduct: 'P-000002', combination: 'ov-green' }),
        row(4, { linkedProduct: 'P-000002' }),
        row(5, { linkedProduct: 'NEW-1' }),
        row(6, { linkedProduct: 'BOX-1', sortOrder: '첫째' }),
        row(7, { linkedProduct: '' }),
      ],
      ctx,
    );

    expect(result).toEqual({
      errors: [
        '2행: 연결상품을 찾을 수 없습니다: NOPE. 같은 파일의 상품키나 등록된 상품코드를 적어 주세요.',
        '3행: 연결상품에 없는 연결조합입니다: ov-green. 연결상품의 조합 시트 값을 그대로 붙여 넣어 주세요.',
        '4행: 옵션이 있는 상품은 연결조합을 적어 주세요.',
        '5행: 같은 파일에서 새로 등록하는 상품은 연결할 수 없습니다.',
        '6행: 정렬은 0 이상 정수여야 합니다: 첫째',
        '7행: 연결상품이 비었습니다.',
      ],
    });
  });

  it('the same link twice is an error with row numbers', () => {
    const result = readAddonRows(
      [row(2, { linkedProduct: 'BOX-1' }), row(3, { linkedProduct: 'BOX-1', label: '상자' })],
      ctx,
    );

    expect(result).toEqual({ errors: ['2, 3행: 같은 연결을 두 번 적었습니다: BOX-1'] });
  });
});

describe('canonicalAddons', () => {
  it('canonical form is stable regardless of row order', () => {
    const a = row(2, { linkedProduct: 'P-000002', combination: 'ov-red', label: '리본', sortOrder: '1' });
    const b = row(3, { linkedProduct: 'BOX-1', sortOrder: '2' });
    const c = row(4, { linkedProduct: 'BOX-2' });
    const d = row(5, { linkedProduct: 'BOX-0' });

    expect(canonicalAddons([a, b, c, d])).toBe(canonicalAddons([d, c, b, a]));
    expect(canonicalAddons([a, b])).not.toBe(canonicalAddons([{ ...a, sortOrder: '3' }, b]));
  });

  it('ignores the row number and the 정렬 numbers themselves, only their order', () => {
    const a = row(2, { linkedProduct: 'P-000002', combination: 'ov-red', sortOrder: '1' });
    const b = row(3, { linkedProduct: 'BOX-1', sortOrder: '2' });

    expect(canonicalAddons([a, b])).toBe(
      canonicalAddons([
        { ...a, rowNumber: '9', sortOrder: '10' },
        { ...b, sortOrder: '20' },
      ]),
    );
  });

  it('is empty for 없음, the same as a product without the sheet rows', () => {
    expect(canonicalAddons([row(2, { linkedProduct: '없음' })])).toBe('');
  });

  it('round-trips through parseCanonicalAddons and reads as a sentence', () => {
    const canonical = canonicalAddons([
      row(2, { linkedProduct: 'P-000002', combination: 'ov-red', label: '리본;=', sortOrder: '1' }),
      row(3, { linkedProduct: 'BOX-1', sortOrder: '2' }),
    ]);

    expect(parseCanonicalAddons(canonical)).toEqual([
      { masterRef: 'P-000002', combination: 'ov-red', label: '리본;=' },
      { masterRef: 'BOX-1', combination: null, label: null },
    ]);
    expect(formatAddons(canonical)).toBe('P-000002 [ov-red] (리본;=), BOX-1');
    expect(formatAddons('')).toBe('(없음)');
  });
});

describe('addonPrefillRows', () => {
  it('writes the saved links in display order and skips links that no longer resolve', () => {
    const rows = addonPrefillRows(
      [
        { masterId: RIBBON_ID, variantId: 'v-red', label: '리본', sortOrder: 1 },
        { masterId: BOX_ID, variantId: 'v-box', label: null, sortOrder: 0 },
        { masterId: 'gone', variantId: 'v-gone', label: null, sortOrder: 2 },
      ],
      (addon) =>
        addon.masterId === RIBBON_ID
          ? { ref: 'RIBBON', combination: 'ov-red' }
          : addon.masterId === BOX_ID
            ? { ref: 'BOX-1', combination: '' }
            : undefined,
    );

    expect(rows).toEqual([
      { linkedProduct: 'BOX-1', combination: '', label: '', sortOrder: '1' },
      { linkedProduct: 'RIBBON', combination: 'ov-red', label: '리본', sortOrder: '2' },
    ]);
  });
});
