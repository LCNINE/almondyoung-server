import type { StockPolicyDto } from '@/lib/types/dto/matching';
import type { EditorRow, SaleMode } from './editor-row';
import {
  changeSaleMode,
  mergePolicy,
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
  return row({
    saleMode: readSaleMode(original),
    date: readSaleDate(original),
    discontinuing: original.discontinuing ?? false,
  });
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
    expect(toMatchingPolicy(row({ saleMode: 'stock' }), policy(flags))).toEqual(
      policy()
    );
  });

  it('재고 없어도 주문 받기로 바꾸면 preStockSellable 만 켠다', () => {
    expect(toMatchingPolicy(row({ saleMode: 'backorder' }), policy())).toEqual(
      policy({ preStockSellable: true })
    );
  });

  it('출시 예정으로 바꾸면 두 값은 두고 출시일을 보낸다', () => {
    expect(
      toMatchingPolicy(
        row({ saleMode: 'comingSoon', date: '2027-03-01' }),
        policy({
          ...flags,
          restockDate: '2027-02-01',
          restockApproximate: true,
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
      toMatchingPolicy(row({ saleMode: 'soldOut' }), policy(flags))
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

    expect(toMatchingPolicy(load(original), original)).toEqual(original);
  });

  it('재입고 예정일을 새로 고르면 대략 표시를 끈다', () => {
    const original = policy({
      restockDate: '2027-02-01',
      restockApproximate: true,
    });

    expect(toMatchingPolicy(row({ date: '2027-02-15' }), original)).toEqual(
      policy({ restockDate: '2027-02-15' })
    );
  });

  it('재입고 예정일을 지우면 날짜와 대략 표시가 함께 지워진다', () => {
    const original = policy({
      restockDate: '2027-02-01',
      restockApproximate: true,
    });

    expect(toMatchingPolicy(row({ date: null }), original)).toEqual(policy());
  });

  it('단종 예정은 줄의 값을 보낸다', () => {
    expect(toMatchingPolicy(row({ discontinuing: true }), policy())).toEqual(
      policy({ discontinuing: true })
    );
  });
});

describe('changeSaleMode', () => {
  const original = policy({
    comingSoonDate: '2027-01-01',
    restockDate: '2027-02-01',
  });

  it('출시 예정으로 바꾸면 원래 출시일을 쓰고 재입고 예정일을 옮기지 않는다', () => {
    const before = row({ date: '2027-03-03' });

    expect(changeSaleMode(before, 'comingSoon', original).date).toBe(
      '2027-01-01'
    );
    expect(changeSaleMode(before, 'comingSoon', policy()).date).toBeNull();
    expect(changeSaleMode(before, 'comingSoon', undefined).date).toBeNull();
  });

  it('출시 예정에서 벗어나면 원래 재입고 예정일을 쓰고 출시일을 옮기지 않는다', () => {
    const before = row({ saleMode: 'comingSoon', date: '2027-03-03' });

    expect(changeSaleMode(before, 'stock', original).date).toBe('2027-02-01');
    expect(changeSaleMode(before, 'soldOut', policy()).date).toBeNull();
  });

  it('날짜의 뜻이 그대로면 쓴 날짜를 지킨다', () => {
    const before = row({ date: '2027-03-03' });

    expect(changeSaleMode(before, 'soldOut', original)).toEqual({
      ...before,
      saleMode: 'soldOut',
    });
    expect(changeSaleMode(before, 'stock', original)).toBe(before);
  });
});

describe('mergePolicy', () => {
  const before = policy({ restockDate: '2027-01-01' });
  const after = policy({
    availabilityOverride: 'coming_soon',
    comingSoonDate: '2027-06-01',
    restockDate: '2027-02-02',
    discontinuing: true,
  });

  it('고친 것이 없으면 서버 값을 모두 받는다', () => {
    expect(mergePolicy(load(before), before, after)).toEqual({
      saleMode: 'comingSoon',
      date: '2027-06-01',
      discontinuing: true,
    });
  });

  it('판매 방식을 고쳤으면 그대로 두고, 날짜는 그 방식의 서버 날짜를 받는다', () => {
    const edited = { ...load(before), saleMode: 'soldOut' as const };

    expect(mergePolicy(edited, before, after)).toEqual({
      saleMode: 'soldOut',
      date: '2027-02-02',
      discontinuing: true,
    });
  });

  it('재입고 예정일만 고쳤으면 서버의 출시 예정을 받고, 고친 날짜도 함께 보낸다', () => {
    const edited = { ...load(before), date: '2027-03-03' };
    const merged = { ...edited, ...mergePolicy(edited, before, after) };

    expect(merged).toMatchObject({
      saleMode: 'comingSoon',
      date: '2027-06-01',
      restockDate: '2027-03-03',
    });
    expect(toMatchingPolicy(merged, after)).toMatchObject({
      availabilityOverride: 'coming_soon',
      comingSoonDate: '2027-06-01',
      restockDate: '2027-03-03',
    });
    expect(changeSaleMode(merged, 'stock', after)).toMatchObject({
      saleMode: 'stock',
      date: '2027-03-03',
      restockDate: undefined,
    });
  });

  it('지운 재입고 예정일도 출시 예정을 받은 뒤에 지운 채로 보낸다', () => {
    const edited = { ...load(before), date: null };
    const merged = { ...edited, ...mergePolicy(edited, before, after) };

    expect(toMatchingPolicy(merged, after).restockDate).toBeNull();
  });

  it('출시일만 고쳤는데 서버가 출시 예정을 풀었으면 서버의 방식을 받는다', () => {
    const edited = { ...load(after), date: '2027-07-07' };

    expect(mergePolicy(edited, after, before)).toEqual({
      saleMode: 'stock',
      date: '2027-01-01',
      discontinuing: false,
    });
  });

  it('맡아 둔 재입고 예정일은 출시 예정이 풀리면 다시 보인다', () => {
    const kept = { ...load(after), restockDate: '2027-03-03' };

    expect(mergePolicy(kept, after, before)).toMatchObject({
      saleMode: 'stock',
      date: '2027-03-03',
    });
  });
});
