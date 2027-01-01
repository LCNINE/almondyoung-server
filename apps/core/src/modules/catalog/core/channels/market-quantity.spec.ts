import type {
  ProductSellableComponentStockType,
  ProductSellableQuantityReason,
} from '../../../inventory/product-sellable-quantity/services/product-sellable-quantity.calculator';
import { marketQuantityOf } from './market-quantity';

type Component = { stock: number; stockType?: ProductSellableComponentStockType };

const projection = (
  reason: ProductSellableQuantityReason,
  components: Component[],
  isSellable = true,
): Parameters<typeof marketQuantityOf>[0]['projection'] => ({
  reason,
  isSellable,
  components: components.map(({ stock, stockType }) => ({
    skuId: 'sku',
    requiredQuantity: 1,
    availableQuantity: stock,
    componentSellableQuantity: stock,
    stockType,
  })),
});

describe('마켓에 보낼 수량', () => {
  it.each([
    ['재고 있음', projection('SELLABLE', [{ stock: 5 }]), 5],
    ['세트는 가장 모자란 구성품만큼', projection('SELLABLE', [{ stock: 5 }, { stock: 3 }]), 3],
    ['마켓에 보내는 최대 수량을 넘는 재고', projection('SELLABLE', [{ stock: 20_000 }]), 9_999],
    ['선판매는 마켓에서 하지 않는다', projection('PRE_STOCK_SELLABLE', [{ stock: 0 }]), 0],
    ['항상 판매도 실제 재고만 보낸다', projection('ALWAYS_SELLABLE_ZERO_STOCK', [{ stock: 3 }]), 3],
    [
      '직배송은 창고 재고를 세지 않는다',
      projection('ALWAYS_SELLABLE_ZERO_STOCK', [{ stock: 0, stockType: 'drop_shipped' }]),
      9_999,
    ],
    [
      '재고를 세지 않는 구성품은 세트 수량을 0 으로 만들지 않는다',
      projection('PRE_STOCK_SELLABLE', [
        { stock: 10, stockType: 'physical' },
        { stock: 0, stockType: 'infinite' },
      ]),
      10,
    ],
    ['구성품이 없는 void 매칭', projection('SELLABLE', []), 9_999],
    ['손으로 품절한 상품은 재고가 있어도 0', projection('MANUAL_OUT_OF_STOCK', [{ stock: 7 }], false), 0],
    ['품절한 직배송', projection('MANUAL_OUT_OF_STOCK', [{ stock: 0, stockType: 'drop_shipped' }], false), 0],
    ['판매중지', projection('NOT_ACTIVE_VERSION', [], false), 0],
  ])('%s', (_name, input, expected) => {
    expect(marketQuantityOf({ listingActive: true, projection: input })).toEqual({
      quantity: expected,
      reason: input.reason,
    });
  });

  it.each([
    'MATCHING_MISSING',
    'MATCHING_PENDING',
    'MATCHING_IGNORED',
    'MATCHING_STRATEGY_UNSUPPORTED',
    'MATCHING_LINK_MISSING',
  ] as const)('창고 품목과 연결되지 않으면(%s) 0 이 아니라 «보내지 않음»이다', (reason) => {
    expect(marketQuantityOf({ listingActive: true, projection: projection(reason, [], false) })).toEqual({
      quantity: null,
      reason,
    });
  });

  it('리스팅을 꺼 두면 재고가 있어도 0 이다', () => {
    expect(marketQuantityOf({ listingActive: false, projection: projection('SELLABLE', [{ stock: 5 }]) })).toEqual({
      quantity: 0,
      reason: 'LISTING_INACTIVE',
    });
  });
});
