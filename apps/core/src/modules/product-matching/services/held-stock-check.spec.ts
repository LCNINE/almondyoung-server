import { BadRequestError } from '@app/shared';
import { HeldStockChangeDto } from '../dto/held-stock-change.dto';
import { assertHeldStockChange, hasHeldStockChanged, isHeldStockApplied, StoredStock } from './held-stock-check';

const VARIANT = '11111111-1111-4111-8111-111111111111';
const SKU_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SKU_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';

const stored: StoredStock = {
  links: [{ skuId: SKU_A, quantity: 1 }],
  policy: {
    preStockSellable: true,
    alwaysSellableZeroStock: false,
    availabilityOverride: null,
    comingSoonDate: null,
    restockDate: null,
    restockApproximate: false,
    discontinuing: false,
  },
};

function change(overrides: Partial<HeldStockChangeDto>): HeldStockChangeDto {
  return { variantId: VARIANT, expected: {}, ...overrides };
}

describe('assertHeldStockChange', () => {
  it('바꿀 값이 없으면 거절한다', () => {
    expect(() => assertHeldStockChange(change({}))).toThrow(BadRequestError);
  });

  it('재고 연결을 바꾸면서 본 연결을 보내지 않으면 거절한다', () => {
    expect(() => assertHeldStockChange(change({ links: [{ skuId: SKU_B, quantity: 1 }] }))).toThrow(BadRequestError);
  });

  it('판매 방식을 바꾸면서 그 값의 본 값을 보내지 않으면 거절한다', () => {
    expect(() =>
      assertHeldStockChange(
        change({
          policy: { availabilityOverride: 'manual_out_of_stock', preStockSellable: true },
          expected: { policy: { availabilityOverride: null } },
        }),
      ),
    ).toThrow(BadRequestError);
  });

  it('바꾸는 값마다 본 값이 있으면 받는다', () => {
    expect(() =>
      assertHeldStockChange(
        change({
          links: [],
          policy: { availabilityOverride: null },
          expected: { links: [{ skuId: SKU_A, quantity: 1 }], policy: { availabilityOverride: 'coming_soon' } },
        }),
      ),
    ).not.toThrow();
  });
});

describe('출시 예정 없는 출시일', () => {
  const NOT_SOON = { availabilityOverride: null, comingSoonDate: null };
  const SOON = { availabilityOverride: 'coming_soon' as const, comingSoonDate: '2027-01-10' };

  it.each([
    ['다른 판매 방식과 함께', { availabilityOverride: null, comingSoonDate: '2027-01-10' }, NOT_SOON],
    ['판매 방식 없이, 화면도 출시 예정이 아닐 때', { comingSoonDate: '2027-01-10' }, NOT_SOON],
    ['판매 방식 없이, 화면이 본 판매 방식도 없이', { comingSoonDate: '2027-01-10' }, { comingSoonDate: null }],
    ['본 값에만', SOON, { availabilityOverride: null, comingSoonDate: '2026-01-01' }],
  ])('%s 보내면 거절한다', (_name, policy, expected) => {
    expect(() => assertHeldStockChange(change({ policy, expected: { policy: expected } }))).toThrow(BadRequestError);
  });

  it.each([
    ['출시 예정과 함께', SOON, NOT_SOON],
    ['화면이 출시 예정으로 본 옵션의 날짜만', { comingSoonDate: '2027-02-01' }, SOON],
    ['출시 예정을 풀며 날짜를 비워', NOT_SOON, SOON],
  ])('%s 보내면 받는다', (_name, policy, expected) => {
    expect(() => assertHeldStockChange(change({ policy, expected: { policy: expected } }))).not.toThrow();
  });
});

describe('isHeldStockApplied', () => {
  it('출시일만 보냈는데 그사이 출시 예정이 풀렸으면 들어간 것으로 보지 않는다', () => {
    const sent = change({
      policy: { comingSoonDate: '2027-02-01' },
      expected: { policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' } },
    });
    const soon: StoredStock = {
      ...stored,
      policy: { ...stored.policy, availabilityOverride: 'coming_soon', comingSoonDate: '2027-02-01' },
    };

    expect(isHeldStockApplied(sent, soon)).toBe(true);
    expect(isHeldStockApplied(sent, stored)).toBe(false);
  });
});

describe('hasHeldStockChanged', () => {
  it('본 연결과 지금 연결이 같으면 순서와 대소문자가 달라도 바뀌지 않은 것으로 본다', () => {
    const both: StoredStock = {
      ...stored,
      links: [
        { skuId: SKU_A, quantity: 1 },
        { skuId: SKU_B, quantity: 2 },
      ],
    };

    expect(
      hasHeldStockChanged(
        change({
          links: [],
          expected: {
            links: [
              { skuId: SKU_B.toUpperCase(), quantity: 2 },
              { skuId: SKU_A, quantity: 1 },
            ],
          },
        }),
        both,
      ),
    ).toBe(false);
  });

  it('그사이 수량이나 재고가 달라졌으면 바뀐 것으로 본다', () => {
    expect(
      hasHeldStockChanged(change({ links: [], expected: { links: [{ skuId: SKU_A, quantity: 2 }] } }), stored),
    ).toBe(true);
    expect(hasHeldStockChanged(change({ links: [], expected: { links: [] } }), stored)).toBe(true);
  });

  it('본 판매 방식과 지금 값이 다르면 바뀐 것으로 본다', () => {
    expect(
      hasHeldStockChanged(
        change({
          policy: { availabilityOverride: 'manual_out_of_stock' },
          expected: { policy: { availabilityOverride: 'coming_soon' } },
        }),
        stored,
      ),
    ).toBe(true);
  });

  it('보내지 않은 값은 그사이 달라졌어도 보지 않는다', () => {
    expect(
      hasHeldStockChanged(change({ policy: { discontinuing: true }, expected: { policy: { discontinuing: false } } }), {
        ...stored,
        policy: { ...stored.policy, restockDate: '2027-01-05', availabilityOverride: 'coming_soon' },
      }),
    ).toBe(false);
  });

  it('출시 예정이 아닐 때 남은 출시일은 없는 값으로 본다', () => {
    expect(
      hasHeldStockChanged(
        change({
          policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-02-01' },
          expected: { policy: { availabilityOverride: null, comingSoonDate: null } },
        }),
        { ...stored, policy: { ...stored.policy, comingSoonDate: '2026-01-01' } },
      ),
    ).toBe(false);
  });

  it('출시일만 달라져도 바뀐 것으로 본다', () => {
    expect(
      hasHeldStockChanged(
        change({
          policy: { availabilityOverride: null, comingSoonDate: null },
          expected: { policy: { availabilityOverride: 'coming_soon', comingSoonDate: '2027-02-01' } },
        }),
        { ...stored, policy: { ...stored.policy, availabilityOverride: 'coming_soon', comingSoonDate: '2027-03-01' } },
      ),
    ).toBe(true);
  });
});
