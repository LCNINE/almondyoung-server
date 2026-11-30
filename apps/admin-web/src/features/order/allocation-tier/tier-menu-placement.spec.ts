import {
  boardTierMenu,
  lookupTierMenu,
  preparationTierMenu,
  reservationTierTarget,
} from './tier-menu-placement';

describe('출고 준비 목록의 순위 메뉴', () => {
  it.each(['ready', 'partial', 'unavailable', 'mergeable', 'needs_info'] as const)(
    '%s 묶음의 상자는 그 출고주문으로 메뉴를 둔다',
    (bucket) => {
      expect(
        preparationTierMenu(bucket, { fulfillmentOrderIds: ['fo-1'] })
      ).toEqual({ kind: 'menu', fulfillmentOrderId: 'fo-1' });
    }
  );

  it('이어서 처리(출고 지시된 상자)에는 메뉴를 두지 않는다', () => {
    expect(
      preparationTierMenu('resume', { fulfillmentOrderIds: ['fo-1'] })
    ).toEqual({ kind: 'none' });
  });

  it('합포장 상자는 메뉴 대신 주문마다 바꾸라고 안내한다', () => {
    expect(
      preparationTierMenu('partial', { fulfillmentOrderIds: ['fo-1', 'fo-2'] })
    ).toEqual({ kind: 'per_order' });
  });

  it('출고주문을 모르는 상자에는 아무것도 두지 않는다', () => {
    expect(
      preparationTierMenu('unavailable', { fulfillmentOrderIds: [] })
    ).toEqual({ kind: 'none' });
  });

  it('옛 core 응답(배포 창)처럼 출고주문 목록이 없으면 메뉴 없이 넘어간다 — 목록 전체가 죽지 않게', () => {
    expect(preparationTierMenu('ready', {})).toEqual({ kind: 'none' });
  });
});

describe('주문 조회의 순위 메뉴', () => {
  it('준비 전 창고 상자는 그 출고주문으로 메뉴를 둔다 — 합포장 상자여도 대상이 정해진다', () => {
    expect(
      lookupTierMenu({ status: 'draft', supplierId: null }, 'fo-1')
    ).toEqual({ kind: 'menu', fulfillmentOrderId: 'fo-1' });
  });

  it.each([
    ['입점사 상자', { status: 'draft', supplierId: 'sup' }],
    ['계획을 확정한 상자', { status: 'planned', supplierId: null }],
    ['나간 상자', { status: 'shipped', supplierId: null }],
  ])('%s에는 메뉴가 없다', (_name, shipment) => {
    expect(lookupTierMenu(shipment, 'fo-1')).toEqual({ kind: 'none' });
  });
});

describe('정체 보드 줄의 순위 메뉴', () => {
  it('재고 확보 단계에서 출고주문이 있으면 메뉴를 둔다', () => {
    expect(boardTierMenu('reserve', { fulfillmentOrderId: 'fo-1' })).toEqual({
      kind: 'menu',
      fulfillmentOrderId: 'fo-1',
    });
  });

  it('출고주문이 없거나 다른 단계면 메뉴가 없다', () => {
    expect(boardTierMenu('reserve', { fulfillmentOrderId: null })).toEqual({
      kind: 'none',
    });
    expect(boardTierMenu('plan', { fulfillmentOrderId: 'fo-1' })).toEqual({
      kind: 'none',
    });
  });
});

describe('재고 예약 줄의 순위 대상', () => {
  it('확정된 상자 줄 예약이면 그 출고주문', () => {
    expect(
      reservationTierTarget({ status: 'confirmed', fulfillmentOrderId: 'fo-1' })
    ).toBe('fo-1');
  });

  it('출고주문이 없거나 확정이 아니면 없다', () => {
    expect(
      reservationTierTarget({ status: 'confirmed', fulfillmentOrderId: null })
    ).toBeNull();
    expect(
      reservationTierTarget({ status: 'released', fulfillmentOrderId: 'fo-1' })
    ).toBeNull();
  });
});
