import {
  calculateProductSellableQuantity,
  ProductSellableQuantityInput,
  UNBOUNDED_SELLABLE_QUANTITY,
} from './product-sellable-quantity.calculator';
import {
  hasProductSellableQuantityProjectionChanged,
  toProductSellableQuantityChangedPayload,
} from './product-sellable-quantity.service';

describe('calculateProductSellableQuantity', () => {
  const now = new Date('2026-05-26T00:00:00.000Z');

  function makeInput(overrides: Partial<ProductSellableQuantityInput> = {}): ProductSellableQuantityInput {
    return {
      variantId: 'variant-1',
      variantStatus: 'active',
      activeVersion: {
        masterId: 'master-1',
        versionId: 'version-1',
      },
      matching: {
        id: 'matching-1',
        status: 'matched',
        strategy: 'variant',
        preStockSellable: false,
        alwaysSellableZeroStock: false,
      },
      components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 10 }],
      ...overrides,
    };
  }

  it('1:1 variant/SKU 매칭은 SKU available quantity를 그대로 판매가능수량으로 사용한다', () => {
    const result = calculateProductSellableQuantity(makeInput(), { now });

    expect(result.sellableQuantity).toBe(10);
    expect(result.stockBoundQuantity).toBe(10);
    expect(result.reason).toBe('SELLABLE');
  });

  it('항상 판매는 재고가 남아 있어도 stock-gated 로 내려가지 않는다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: {
          id: 'matching-1',
          status: 'matched',
          strategy: 'variant',
          preStockSellable: false,
          alwaysSellableZeroStock: true,
        },
      }),
      { now },
    );

    expect(result.reason).toBe('ALWAYS_SELLABLE_ZERO_STOCK');
    expect(result.sellableQuantity).toBe(UNBOUNDED_SELLABLE_QUANTITY);
    expect(result.stockBoundQuantity).toBe(10);
  });

  it('수동 품절도 실제 구성품 재고는 보존해 입고 시 재입고 일정을 해제할 수 있다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        availabilityOverride: 'manual_out_of_stock',
        components: [
          { skuId: 'sku-1', requiredQuantity: 2, availableQuantity: 10 },
          { skuId: 'sku-2', requiredQuantity: 3, availableQuantity: 9 },
        ],
      }),
      { now },
    );

    expect(result).toMatchObject({
      stockBoundQuantity: 3,
      sellableQuantity: 0,
      isSellable: false,
      reason: 'MANUAL_OUT_OF_STOCK',
    });
  });

  it('matched + void 전략은 SKU 링크 없이 재고 비제한 판매가능수량으로 계산한다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: {
          id: 'matching-1',
          status: 'matched',
          strategy: 'void',
          preStockSellable: false,
          alwaysSellableZeroStock: false,
        },
        components: [],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(UNBOUNDED_SELLABLE_QUANTITY);
    expect(result.stockBoundQuantity).toBe(UNBOUNDED_SELLABLE_QUANTITY);
    expect(result.isSellable).toBe(true);
    expect(result.reason).toBe('SELLABLE');
  });

  it('matched + void 전략도 판매기간 전이면 판매불가로 계산한다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        activeVersion: {
          masterId: 'master-1',
          versionId: 'version-1',
          salesStartDate: new Date('2026-06-01T00:00:00.000Z'),
        },
        matching: {
          id: 'matching-1',
          status: 'matched',
          strategy: 'void',
          preStockSellable: false,
          alwaysSellableZeroStock: false,
        },
        components: [],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.isSellable).toBe(false);
    expect(result.reason).toBe('SALES_NOT_STARTED');
  });

  it('multi-SKU 세트 매칭은 가장 부족한 컴포넌트 수량으로 제한된다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        components: [
          { skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 9 },
          { skuId: 'sku-2', requiredQuantity: 1, availableQuantity: 3 },
          { skuId: 'sku-3', requiredQuantity: 1, availableQuantity: 5 },
        ],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(3);
    expect(result.components.map((component) => component.componentSellableQuantity)).toEqual([9, 3, 5]);
  });

  it('매칭이 없으면 판매불가 0으로 표현한다', () => {
    const result = calculateProductSellableQuantity(makeInput({ matching: null, components: [] }), { now });

    expect(result.sellableQuantity).toBe(0);
    expect(result.isSellable).toBe(false);
    expect(result.reason).toBe('MATCHING_MISSING');
  });

  it('pending 매칭은 전략 미결정 상태로 판매불가 0을 반환한다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: {
          id: 'matching-1',
          status: 'pending',
          strategy: null,
          preStockSellable: true,
          alwaysSellableZeroStock: false,
        },
        components: [],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.isSellable).toBe(false);
    expect(result.reason).toBe('MATCHING_PENDING');
  });

  it('legacy ignored 매칭은 void 전략이 있어도 미해결 상태로 판매불가 0을 반환한다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: {
          id: 'matching-1',
          status: 'ignored',
          strategy: 'void',
          preStockSellable: true,
          alwaysSellableZeroStock: false,
        },
        components: [],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.isSellable).toBe(false);
    expect(result.reason).toBe('MATCHING_IGNORED');
  });

  it('컴포넌트 재고가 0이면 판매가능수량 0으로 제한된다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        components: [
          { skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 10 },
          { skuId: 'sku-2', requiredQuantity: 1, availableQuantity: 0 },
        ],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.stockBoundQuantity).toBe(0);
    expect(result.reason).toBe('INSUFFICIENT_COMPONENT_STOCK');
  });

  it('컴포넌트 재고가 required quantity보다 적으면 판매가능수량 0으로 제한된다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        components: [{ skuId: 'sku-1', requiredQuantity: 2, availableQuantity: 1 }],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.stockBoundQuantity).toBe(0);
    expect(result.reason).toBe('INSUFFICIENT_COMPONENT_STOCK');
  });

  it('컴포넌트 required quantity가 1보다 크면 floor(available / required)를 사용한다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        components: [{ skuId: 'sku-1', requiredQuantity: 2, availableQuantity: 5 }],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(2);
    expect(result.components[0]).toMatchObject({
      requiredQuantity: 2,
      availableQuantity: 5,
      componentSellableQuantity: 2,
    });
  });

  it('active 버전에 속하지 않은 variant는 판매불가 0으로 표현한다', () => {
    const result = calculateProductSellableQuantity(makeInput({ activeVersion: null }), { now });

    expect(result.sellableQuantity).toBe(0);
    expect(result.reason).toBe('NOT_ACTIVE_VERSION');
  });

  it('inactive variant는 판매불가 0으로 표현한다', () => {
    const result = calculateProductSellableQuantity(makeInput({ variantStatus: 'inactive' }), { now });

    expect(result.sellableQuantity).toBe(0);
    expect(result.reason).toBe('VARIANT_INACTIVE');
  });

  it('pre-stock 판매 정책은 SKU stock-bound 수량이 0이어도 공유 판매가능수량을 열어 둔다', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: {
          id: 'matching-1',
          status: 'matched',
          strategy: 'variant',
          preStockSellable: true,
          alwaysSellableZeroStock: false,
        },
        components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0 }],
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(UNBOUNDED_SELLABLE_QUANTITY);
    expect(result.stockBoundQuantity).toBe(0);
    expect(result.reason).toBe('PRE_STOCK_SELLABLE');
  });

  it('manual out-of-stock override projects zero even without matching or SKU links', () => {
    const result = calculateProductSellableQuantity(
      makeInput({
        matching: null,
        components: [],
        availabilityOverride: 'manual_out_of_stock',
      }),
      { now },
    );

    expect(result.sellableQuantity).toBe(0);
    expect(result.stockBoundQuantity).toBe(0);
    expect(result.isSellable).toBe(false);
    expect(result.reason).toBe('MANUAL_OUT_OF_STOCK');
    expect(result.availabilityOverride).toBe('manual_out_of_stock');
  });

  it('manual out-of-stock override wins over void strategy but not over inactive variant', () => {
    const voidResult = calculateProductSellableQuantity(
      makeInput({
        availabilityOverride: 'manual_out_of_stock',
        matching: {
          id: 'matching-1',
          status: 'matched',
          strategy: 'void',
          preStockSellable: true,
          alwaysSellableZeroStock: true,
        },
        components: [],
      }),
      { now },
    );

    expect(voidResult.sellableQuantity).toBe(0);
    expect(voidResult.isSellable).toBe(false);
    expect(voidResult.reason).toBe('MANUAL_OUT_OF_STOCK');

    const inactiveResult = calculateProductSellableQuantity(
      makeInput({
        variantStatus: 'inactive',
        availabilityOverride: 'manual_out_of_stock',
      }),
      { now },
    );

    expect(inactiveResult.reason).toBe('VARIANT_INACTIVE');
  });

  it('ProductSellableQuantityChanged payload는 원인 없이 현재 projection 상태를 담는다', () => {
    const projection = calculateProductSellableQuantity(makeInput(), { now });

    expect(toProductSellableQuantityChangedPayload(projection)).toEqual({
      variantId: 'variant-1',
      masterId: 'master-1',
      versionId: 'version-1',
      matchingId: 'matching-1',
      sellableQuantity: 10,
      stockBoundQuantity: 10,
      isSellable: true,
      reason: 'SELLABLE',
      availabilityOverride: null,
      comingSoonDate: null,
      discontinuing: false,
      unlimitedStock: false,
      inboundDate: null,
      inboundApproximate: false,
      preStockSellable: false,
      calculatedAt: now.toISOString(),
    });
  });

  it('projection 비교는 calculatedAt 변화만으로 변경됐다고 보지 않는다', () => {
    const projection = calculateProductSellableQuantity(makeInput(), { now });

    expect(
      hasProductSellableQuantityProjectionChanged(projection, {
        masterId: projection.masterId,
        versionId: projection.versionId,
        matchingId: projection.matchingId,
        sellableQuantity: projection.sellableQuantity,
        stockBoundQuantity: projection.stockBoundQuantity,
        isSellable: projection.isSellable,
        reason: projection.reason,
      }),
    ).toBe(false);
  });

  describe('판매 기간 밖', () => {
    it.each([
      ['판매 시작 전', { salesStartDate: new Date('2026-06-01T00:00:00.000Z') }, 'SALES_NOT_STARTED'],
      ['판매 종료 뒤', { salesEndDate: new Date('2026-05-01T00:00:00.000Z') }, 'SALES_ENDED'],
    ])('%s 에는 팔지 않지만 실재고는 그대로 알려 준다', (_name, dates, reason) => {
      const result = calculateProductSellableQuantity(
        makeInput({ activeVersion: { masterId: 'master-1', versionId: 'version-1', ...dates } }),
        { now },
      );

      expect(result).toMatchObject({ reason, isSellable: false, sellableQuantity: 0, stockBoundQuantity: 10 });
    });

    it('재고를 세지 않는 매칭이면 0 으로 둔다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          activeVersion: {
            masterId: 'master-1',
            versionId: 'version-1',
            salesStartDate: new Date('2026-06-01T00:00:00.000Z'),
          },
          matching: null,
        }),
        { now },
      );

      expect(result).toMatchObject({ reason: 'SALES_NOT_STARTED', stockBoundQuantity: 0 });
    });
  });

  describe('출시예정(coming_soon)', () => {
    // 판매를 여는 건 날짜가 아니라 입고다 — ADR-0028.
    it('재고가 없으면 COMING_SOON 으로 0 을 낸다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          comingSoonDate: '2026-08-10',
          components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0 }],
        }),
        { now },
      );

      expect(result.sellableQuantity).toBe(0);
      expect(result.isSellable).toBe(false);
      expect(result.reason).toBe('COMING_SOON');
      expect(result.comingSoonDate).toBe('2026-08-10');
    });

    it('재고가 있어도 출시 예정 표시가 남아 있으면 팔지 않고 실재고만 알려 준다', () => {
      const result = calculateProductSellableQuantity(makeInput({ availabilityOverride: 'coming_soon' }), { now });

      expect(result.sellableQuantity).toBe(0);
      expect(result.isSellable).toBe(false);
      expect(result.reason).toBe('COMING_SOON');
      expect(result.stockBoundQuantity).toBe(10);
    });

    it('재고가 있는 출시 예정은 항상 판매로도 열리지 않는다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          matching: {
            id: 'matching-1',
            status: 'matched',
            strategy: 'variant',
            preStockSellable: true,
            alwaysSellableZeroStock: true,
          },
        }),
        { now },
      );

      expect(result.isSellable).toBe(false);
      expect(result.reason).toBe('COMING_SOON');
      expect(result.stockBoundQuantity).toBe(10);
    });

    it('선판매를 이긴다 — 재고 0 이면 팔리지 않는다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          matching: {
            id: 'matching-1',
            status: 'matched',
            strategy: 'variant',
            preStockSellable: true,
            alwaysSellableZeroStock: false,
          },
          components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0 }],
        }),
        { now },
      );

      expect(result.sellableQuantity).toBe(0);
      expect(result.reason).toBe('COMING_SOON');
    });

    it('항상판매를 이긴다 — 재고 0 이면 팔리지 않는다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          matching: {
            id: 'matching-1',
            status: 'matched',
            strategy: 'variant',
            preStockSellable: false,
            alwaysSellableZeroStock: true,
          },
          components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0 }],
        }),
        { now },
      );

      expect(result.sellableQuantity).toBe(0);
      expect(result.reason).toBe('COMING_SOON');
    });

    it('매칭이 없어도 COMING_SOON 이다 — MATCHING_MISSING 은 non-stock-gated 라 팔려버린다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({ availabilityOverride: 'coming_soon', matching: null }),
        { now },
      );

      expect(result.sellableQuantity).toBe(0);
      expect(result.reason).toBe('COMING_SOON');
    });

    it('매칭이 pending 이어도 COMING_SOON 이다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          matching: {
            id: 'matching-1',
            status: 'pending',
            strategy: 'variant',
            preStockSellable: false,
            alwaysSellableZeroStock: false,
          },
        }),
        { now },
      );

      expect(result.reason).toBe('COMING_SOON');
    });

    it('void 매칭은 실재고가 없어 자동 해제 대상이 아니다 — 판매도 막힌다', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          availabilityOverride: 'coming_soon',
          matching: {
            id: 'matching-1',
            status: 'matched',
            strategy: 'void',
            preStockSellable: false,
            alwaysSellableZeroStock: false,
          },
        }),
        { now },
      );

      expect(result.sellableQuantity).toBe(0);
      expect(result.reason).toBe('COMING_SOON');
    });

    it('날짜만 바뀌어도 변경으로 잡는다 — 안 그러면 Medusa 까지 전파되지 않는다', () => {
      const current = calculateProductSellableQuantity(
        makeInput({ availabilityOverride: 'coming_soon', comingSoonDate: '2026-08-12' }),
        { now },
      );

      expect(
        hasProductSellableQuantityProjectionChanged(current, {
          masterId: current.masterId,
          versionId: current.versionId,
          matchingId: current.matchingId,
          sellableQuantity: current.sellableQuantity,
          stockBoundQuantity: current.stockBoundQuantity,
          isSellable: current.isSellable,
          reason: current.reason,
          comingSoonDate: '2026-08-10',
        }),
      ).toBe(true);
    });
  });

  it('단종 예정만 바뀌어도 변경으로 잡는다 — 재고·사유가 그대로라 이게 없으면 전파되지 않는다', () => {
    const current = calculateProductSellableQuantity(makeInput({ discontinuing: true }), { now });

    expect(current.discontinuing).toBe(true);
    expect(
      hasProductSellableQuantityProjectionChanged(current, {
        masterId: current.masterId,
        versionId: current.versionId,
        matchingId: current.matchingId,
        sellableQuantity: current.sellableQuantity,
        stockBoundQuantity: current.stockBoundQuantity,
        isSellable: current.isSellable,
        reason: current.reason,
        comingSoonDate: current.comingSoonDate,
        discontinuing: false,
      }),
    ).toBe(true);
  });
  describe('직배송(unlimitedStock)', () => {
    const alwaysSellable = {
      id: 'matching-1',
      status: 'matched' as const,
      strategy: 'variant' as const,
      preStockSellable: false,
      alwaysSellableZeroStock: true,
    };

    it('모든 구성품이 직배송·무한 SKU 면 true', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          matching: alwaysSellable,
          components: [
            { skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0, stockType: 'drop_shipped' },
            { skuId: 'sku-2', requiredQuantity: 1, availableQuantity: 0, stockType: 'infinite' },
          ],
        }),
        { now },
      );

      expect(result.unlimitedStock).toBe(true);
      expect(toProductSellableQuantityChangedPayload(result).unlimitedStock).toBe(true);
    });

    it('실물 SKU 가 하나라도 섞이면 false', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          matching: alwaysSellable,
          components: [
            { skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0, stockType: 'drop_shipped' },
            { skuId: 'sku-2', requiredQuantity: 1, availableQuantity: 4, stockType: 'physical' },
          ],
        }),
        { now },
      );

      expect(result.unlimitedStock).toBe(false);
    });

    it('stockType 을 모르면 실물로 본다', () => {
      expect(calculateProductSellableQuantity(makeInput(), { now }).unlimitedStock).toBe(false);
    });

    it('void 매칭은 false', () => {
      const result = calculateProductSellableQuantity(
        makeInput({
          matching: { ...alwaysSellable, strategy: 'void', alwaysSellableZeroStock: false },
          components: [],
        }),
        { now },
      );

      expect(result.unlimitedStock).toBe(false);
    });

    it('출시예정·수동품절이면 false', () => {
      const components = [
        { skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0, stockType: 'drop_shipped' as const },
      ];

      for (const availabilityOverride of ['coming_soon', 'manual_out_of_stock'] as const) {
        const result = calculateProductSellableQuantity(
          makeInput({ matching: alwaysSellable, components, availabilityOverride }),
          { now },
        );

        expect(result.unlimitedStock).toBe(false);
      }
    });

    it('직배송 표시만 바뀌어도 변경으로 잡는다', () => {
      const current = calculateProductSellableQuantity(
        makeInput({
          matching: alwaysSellable,
          components: [{ skuId: 'sku-1', requiredQuantity: 1, availableQuantity: 0, stockType: 'drop_shipped' }],
        }),
        { now },
      );

      expect(
        hasProductSellableQuantityProjectionChanged(current, {
          masterId: current.masterId,
          versionId: current.versionId,
          matchingId: current.matchingId,
          sellableQuantity: current.sellableQuantity,
          stockBoundQuantity: current.stockBoundQuantity,
          isSellable: current.isSellable,
          reason: current.reason,
          comingSoonDate: current.comingSoonDate,
          discontinuing: current.discontinuing,
          unlimitedStock: false,
        }),
      ).toBe(true);
    });
  });
});
