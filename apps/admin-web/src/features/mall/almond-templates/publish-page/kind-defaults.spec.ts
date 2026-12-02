import { PRINT_KINDS } from '@/lib/types/dto/print-catalog';
import {
  basePriceFor,
  defaultShippingGroupCode,
  detailBlocks,
  fixedPick,
  priceTableLabel,
  startPriceMethod,
  tablePrice,
} from './kind-defaults';

const card = { width: 90, height: 50 };

describe('kind defaults', () => {
  it('starts every kind with a price table at that table, leaflet at twice the cost', () => {
    for (const kind of [
      'card',
      'bizcard',
      'nail',
      'mini',
      'pet',
      'window',
      'menu',
    ] as const) {
      expect(startPriceMethod(kind)).toBe('table');
      expect(priceTableLabel(kind)).not.toBeNull();
    }
    expect(startPriceMethod('leaflet')).toBe(2);
    expect(priceTableLabel('leaflet')).toBeNull();
  });

  it('picks the shipping group of each kind', () => {
    expect(defaultShippingGroupCode('card')).toBe('print-card');
    expect(defaultShippingGroupCode('bizcard')).toBe('print-card');
    expect(defaultShippingGroupCode('nail')).toBe('print-card');
    expect(defaultShippingGroupCode('leaflet')).toBe('print-card');
    expect(defaultShippingGroupCode('mini')).toBe('print-mini');
    expect(defaultShippingGroupCode('pet')).toBe('print-sign');
    expect(defaultShippingGroupCode('window')).toBe('print-sign');
    expect(defaultShippingGroupCode('menu')).toBe('print-board');
  });

  it('covers every print kind', () => {
    for (const kind of PRINT_KINDS)
      expect(() => startPriceMethod(kind)).not.toThrow();
  });
});

describe('tablePrice', () => {
  it('reads the business card table in either orientation', () => {
    expect(
      tablePrice('bizcard', card, { paperno: 22904, colorno: 255, qty: 500 })
    ).toBe(12900);
    expect(
      tablePrice(
        'card',
        { width: 50, height: 90 },
        { paperno: 22904, colorno: 256, qty: 1000 }
      )
    ).toBe(24900);
    expect(
      tablePrice('bizcard', card, { paperno: 22908, colorno: 256, qty: 500 })
    ).toBe(17900);
  });

  it('has no price for a combo or size the table does not list', () => {
    expect(
      tablePrice('bizcard', card, { paperno: 22908, colorno: 255, qty: 500 })
    ).toBeNull();
    expect(
      tablePrice(
        'bizcard',
        { width: 140, height: 60 },
        { paperno: 22904, colorno: 255, qty: 500 }
      )
    ).toBeNull();
    expect(
      tablePrice(
        'leaflet',
        { width: 210, height: 297 },
        { paperno: 1, colorno: 255, qty: 4 }
      )
    ).toBeNull();
  });

  it('adds the nail tip both-sides and matte surcharges', () => {
    const nail = { width: 90, height: 90 };
    expect(
      tablePrice('nail', nail, { paperno: 22904, colorno: 255, qty: 500 })
    ).toBe(19000);
    expect(
      tablePrice('nail', nail, { paperno: 22904, colorno: 256, qty: 1000 })
    ).toBe(33000);
    expect(
      tablePrice('nail', nail, { paperno: 22908, colorno: 255, qty: 500 })
    ).toBe(22000);
    expect(
      tablePrice('nail', nail, { paperno: 22908, colorno: 256, qty: 500 })
    ).toBe(26000);
  });

  it('prices signs and boards by size and count', () => {
    expect(
      tablePrice(
        'mini',
        { width: 180, height: 420 },
        { paperno: 1, colorno: 302, qty: 5 }
      )
    ).toBe(75000);
    expect(
      tablePrice(
        'pet',
        { width: 600, height: 1800 },
        { paperno: 1, colorno: 302, qty: 3 }
      )
    ).toBe(85000);
    expect(
      tablePrice(
        'window',
        { width: 800, height: 800 },
        { paperno: 1, colorno: 302, qty: 2 }
      )
    ).toBe(39600);
    expect(
      tablePrice(
        'menu',
        { width: 297, height: 420 },
        { paperno: 1, colorno: 302, qty: 2 }
      )
    ).toBe(75600);
    expect(
      tablePrice(
        'menu',
        { width: 210, height: 148 },
        { paperno: 1, colorno: 302, qty: 1 }
      )
    ).toBe(22000);
  });
});

describe('basePriceFor', () => {
  it('uses the table when the combo is listed', () => {
    expect(
      basePriceFor(
        'table',
        'bizcard',
        card,
        { paperno: 22904, colorno: 255, qty: 500 },
        3100
      )
    ).toBe(12900);
  });

  it('fills a combo missing from the table at 2.5 times the cost', () => {
    expect(
      basePriceFor(
        'table',
        'bizcard',
        card,
        { paperno: 22908, colorno: 255, qty: 500 },
        3100
      )
    ).toBe(7800);
  });

  it('multiplies the cost when a multiplier is chosen', () => {
    expect(
      basePriceFor(
        2,
        'bizcard',
        card,
        { paperno: 22904, colorno: 255, qty: 500 },
        3100
      )
    ).toBe(6200);
    expect(
      basePriceFor(
        3,
        'leaflet',
        { width: 210, height: 297 },
        { paperno: 1, colorno: 255, qty: 4 },
        1000
      )
    ).toBe(3000);
  });
});

describe('detailBlocks', () => {
  const titles = (kind: Parameters<typeof detailBlocks>[0]) =>
    detailBlocks(kind).map((b) => b.title);

  it('shows 3D and paper comparison only for the kinds the storefront draws them', () => {
    expect(titles('bizcard')).toEqual(
      expect.arrayContaining(['3D 미리보기', '용지 비교'])
    );
    expect(titles('pet')).toContain('3D 미리보기');
    expect(titles('pet')).not.toContain('용지 비교');
    expect(titles('window')).not.toContain('3D 미리보기');
    expect(titles('leaflet')).not.toContain('3D 미리보기');
  });

  it('puts the addendum right under the hero', () => {
    const blocks = titles('menu');
    expect(blocks.indexOf('덧붙인 내용')).toBe(blocks.indexOf('장면 사진') + 1);
  });
});

describe('fixedPick', () => {
  const colors = [
    { colorno: 255, label: '단면 칼라4도', jobno: 1 },
    { colorno: 256, label: '양면 칼라8도', jobno: 2 },
  ];
  const paper = (paperno: number) => ({ paperno, label: String(paperno) });

  it('picks the card papers and price table quantities, one side when the template has no back', () => {
    const options = {
      papers: [paper(22904), paper(22906), paper(22908)],
      colors,
      quantities: [{ key: 'all', values: [500, 1000, 2000] }],
    };

    expect(fixedPick('card', card, options, false)).toEqual({ papers: [22904, 22908], colors: [255], qtys: [500, 1000] });
    expect(fixedPick('card', card, { ...options, colors: [colors[1]] }, true).colors).toEqual([256]);
  });

  it('takes the price table quantities of the size and 3T for a menu board', () => {
    const options = {
      papers: [paper(21044), paper(21046)],
      colors: [{ colorno: 1, label: '단면 칼라', jobno: 1 }],
      quantities: [{ key: 'all', values: Array.from({ length: 100 }, (_, i) => i + 1) }],
    };

    expect(fixedPick('menu', { width: 210, height: 297 }, options, false)).toEqual({ papers: [21046], colors: [1], qtys: [1, 2] });
    expect(fixedPick('mini', { width: 150, height: 300 }, options, false).qtys).toEqual([1, 2, 5]);
  });

  it('takes the first three leaflet quantities and falls back to the first paper', () => {
    const options = { papers: [paper(1)], colors, quantities: [{ key: 'sizeno:5577', values: [4, 8, 12, 16] }] };

    expect(fixedPick('leaflet', { width: 210, height: 297 }, options, false)).toEqual({ papers: [1], colors: [255], qtys: [4, 8, 12] });
  });
});
