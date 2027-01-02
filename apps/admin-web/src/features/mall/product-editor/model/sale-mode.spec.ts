import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { EditorRow, SaleMode } from './editor-row';
import {
  changeSaleMode,
  readSale,
  readSaleDate,
  readSaleMode,
  toMatchingPolicy,
} from './sale-mode';

function row(patch: Partial<EditorRow> = {}): EditorRow {
  return {
    key: 'single',
    variantId: 'a',
    label: '',
    price: 1800,
    membershipPrice: null,
    sku: null,
    bundle: null,
    quantityPerSale: 1,
    saleMode: 'stock',
    date: null,
    discontinuing: false,
    active: true,
    ...patch,
  };
}

function policy(patch: Partial<StockPolicyDto> = {}): StockPolicyDto {
  return {
    preStockSellable: false,
    alwaysSellableZeroStock: false,
    availabilityOverride: null,
    comingSoonDate: null,
    restockDate: null,
    restockApproximate: false,
    discontinuing: false,
    ...patch,
  };
}

function load(original: StockPolicyDto): EditorRow {
  return row(readSale(original));
}

describe('readSaleMode', () => {
  const cases: [Partial<StockPolicyDto>, SaleMode][] = [
    [{}, 'stock'],
    [{ preStockSellable: true }, 'backorder'],
    [{ alwaysSellableZeroStock: true }, 'backorder'],
    [{ availabilityOverride: 'coming_soon' }, 'comingSoon'],
    [{ availabilityOverride: 'manual_out_of_stock' }, 'soldOut'],
    [
      { preStockSellable: true, availabilityOverride: 'manual_out_of_stock' },
      'soldOut',
    ],
  ];

  it.each(cases)('%j 는 %s 다', (patch, mode) => {
    expect(readSaleMode(policy(patch))).toBe(mode);
  });
});

describe('readSaleDate', () => {
  it('출시 예정이면 출시일, 아니면 재입고 예정일이다', () => {
    const dates = { comingSoonDate: '2027-01-01', restockDate: '2027-02-01' };

    expect(
      readSaleDate(policy({ ...dates, availabilityOverride: 'coming_soon' }))
    ).toBe('2027-01-01');
    expect(readSaleDate(policy(dates))).toBe('2027-02-01');
  });
});

describe('toMatchingPolicy', () => {
  const flags = { preStockSellable: true, alwaysSellableZeroStock: true };

  it('재고만큼만 판매로 바꾸면 두 값을 끈다', () => {
    expect(toMatchingPolicy(row({ policy: policy(flags) }))).toEqual(policy());
  });

  it('재고 없어도 주문 받기로 바꾸면 preStockSellable 만 켠다', () => {
    expect(
      toMatchingPolicy(row({ saleMode: 'backorder', policy: policy() }))
    ).toEqual(policy({ preStockSellable: true }));
  });

  it('출시 예정으로 바꾸면 두 값은 두고 출시일을 보낸다', () => {
    expect(
      toMatchingPolicy(
        row({
          saleMode: 'comingSoon',
          date: '2027-03-01',
          policy: policy({
            ...flags,
            restockDate: '2027-02-01',
            restockApproximate: true,
          }),
        })
      )
    ).toEqual(
      policy({
        ...flags,
        availabilityOverride: 'coming_soon',
        comingSoonDate: '2027-03-01',
        restockDate: '2027-02-01',
        restockApproximate: true,
      })
    );
  });

  it('품절로 표시로 바꾸면 두 값은 둔다', () => {
    expect(
      toMatchingPolicy(row({ saleMode: 'soldOut', policy: policy(flags) }))
    ).toEqual(
      policy({ ...flags, availabilityOverride: 'manual_out_of_stock' })
    );
  });

  const originals: Partial<StockPolicyDto>[] = [
    {},
    { alwaysSellableZeroStock: true },
    { preStockSellable: true, alwaysSellableZeroStock: true },
    { restockDate: '2027-02-01', restockApproximate: true },
    {
      availabilityOverride: 'coming_soon',
      comingSoonDate: '2027-01-01',
      restockDate: '2027-02-01',
      restockApproximate: true,
      alwaysSellableZeroStock: true,
    },
    {
      availabilityOverride: 'manual_out_of_stock',
      preStockSellable: true,
      discontinuing: true,
    },
  ];

  it.each(originals)('%j 를 안 바꾸면 그대로 나간다', (patch) => {
    const original = policy(patch);

    expect(toMatchingPolicy(load(original))).toEqual(original);
  });

  it('재입고 예정일을 새로 고르면 대략 표시를 끈다', () => {
    const original = policy({
      restockDate: '2027-02-01',
      restockApproximate: true,
    });

    expect(
      toMatchingPolicy(row({ date: '2027-02-15', policy: original }))
    ).toEqual(policy({ restockDate: '2027-02-15' }));
  });

  it('재입고 예정일을 지우면 날짜와 대략 표시가 함께 지워진다', () => {
    const original = policy({
      restockDate: '2027-02-01',
      restockApproximate: true,
    });

    expect(toMatchingPolicy(row({ date: null, policy: original }))).toEqual(
      policy()
    );
  });

  it('단종 예정은 줄의 값을 보낸다', () => {
    expect(
      toMatchingPolicy(row({ discontinuing: true, policy: policy() }))
    ).toEqual(policy({ discontinuing: true }));
  });
});

describe('changeSaleMode', () => {
  it('판매 방식을 바꿨다 되돌리면 마지막에 쓴 날짜가 나온다', () => {
    const opened = load(policy({ restockDate: '2027-01-10' }));
    const soon = changeSaleMode(
      { ...opened, date: '2027-01-20' },
      'comingSoon'
    );
    const back = changeSaleMode({ ...soon, date: '2027-03-01' }, 'stock');

    expect(back.date).toBe('2027-01-20');
    expect(changeSaleMode(back, 'comingSoon').date).toBe('2027-03-01');
  });

  it('쓴 적 없는 날짜는 비우고, 다른 뜻의 날짜를 옮기지 않는다', () => {
    const stock = row({ date: '2027-03-03', policy: policy() });
    const soon = row({ ...stock, saleMode: 'comingSoon' });

    expect(changeSaleMode(stock, 'comingSoon').date).toBeNull();
    expect(changeSaleMode(soon, 'soldOut').date).toBeNull();
  });

  it('출시 예정으로 바꿔도 바꾸기 전에 쓴 재입고 예정일을 지킨다', () => {
    const opened = load(
      policy({ restockDate: '2027-02-01', restockApproximate: true })
    );

    expect(toMatchingPolicy(changeSaleMode(opened, 'comingSoon'))).toEqual(
      policy({
        availabilityOverride: 'coming_soon',
        restockDate: '2027-02-01',
        restockApproximate: true,
      })
    );
    expect(
      toMatchingPolicy(
        changeSaleMode({ ...opened, date: '2027-02-09' }, 'comingSoon')
      )
    ).toMatchObject({ restockDate: '2027-02-09', restockApproximate: false });
  });

  it('날짜의 뜻이 그대로면 쓴 날짜를 지킨다', () => {
    const before = row({ date: '2027-03-03' });

    expect(changeSaleMode(before, 'soldOut')).toEqual({
      ...before,
      saleMode: 'soldOut',
    });
    expect(changeSaleMode(before, 'stock')).toBe(before);
  });
});
