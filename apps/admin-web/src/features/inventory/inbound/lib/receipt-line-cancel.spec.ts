import {
  cancelEffectText,
  holdersText,
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  limitText,
  receiptLineCancelRoute,
  receiptLineCancelText,
  receiptLineName,
} from './receipt-line-cancel';

const PUTAWAY_CANCEL_HINT =
  '오늘 적치한 것은 물류앱에서 적치를 취소한 뒤 입고를 취소할 수 있어요';

describe('receiptLineCancelRoute', () => {
  it('발주·직접·선적 입고를 가른다', () => {
    expect(receiptLineCancelRoute('purchase_order')).toBe('purchase_order');
    expect(receiptLineCancelRoute('direct')).toBe('direct');
    expect(receiptLineCancelRoute('inbound_shipment')).toBe('inbound_shipment');
  });
  it('출처를 모르면 지금처럼 직접 취소', () => {
    expect(receiptLineCancelRoute(null)).toBe('direct');
    expect(receiptLineCancelRoute(undefined)).toBe('direct');
  });
  it('안내 문구', () => {
    expect(INBOUND_SHIPMENT_CANCEL_NOTICE).toBe(
      '선적 상자 입고는 물류앱에서 상자째 취소해요'
    );
  });
});

describe('receiptLineName', () => {
  it('상품명과 옵션명을 이어 적는다', () => {
    expect(receiptLineName({ groupName: '필튜브', skuName: '핑크' })).toBe(
      '필튜브 핑크'
    );
  });

  it('상품명이 없거나 옵션명과 같으면 한 번만 적는다', () => {
    expect(receiptLineName({ groupName: null, skuName: '핑크' })).toBe('핑크');
    expect(receiptLineName({ groupName: '핑크', skuName: '핑크' })).toBe(
      '핑크'
    );
  });

  it('이름을 모르면 null', () => {
    expect(receiptLineName({})).toBeNull();
  });
});

describe('receiptLineCancelText', () => {
  type Line = Parameters<typeof receiptLineCancelText>[0];

  const text = (over: Partial<Line> = {}) =>
    receiptLineCancelText({
      quantity: 3,
      putawayFromOriginQty: 0,
      returnedQty: 0,
      canceledQty: 0,
      source: 'direct',
      ...over,
    });

  const putaway: Partial<Line> = {
    putawayFromOriginQty: 3,
    canCancel: false,
    cancelBlockReason: 'PUTAWAY_EXISTS',
  };

  it('남은 수량이 있으면 일부를 적치, 회송, 취소했어도 막지 않는다', () => {
    expect(text()).toEqual({ blocked: null, hint: null });
    expect(
      text({ putawayFromOriginQty: 1, returnedQty: 1 }).blocked
    ).toBeNull();
    expect(text({ canceledQty: 2 }).blocked).toBeNull();
  });

  it('남은 수량이 없으면 적치와 회송 가운데 있는 것만 말한다', () => {
    expect(text(putaway)).toEqual({
      blocked: '이미 3개를 적치해서 취소할 수 없어요',
      hint: PUTAWAY_CANCEL_HINT,
    });
    expect(text({ returnedQty: 3 }).blocked).toBe(
      '이미 3개를 회송해서 취소할 수 없어요'
    );
    expect(text({ returnedQty: 1, canceledQty: 2 }).blocked).toBe(
      '이미 1개를 회송해서 취소할 수 없어요'
    );
    expect(text({ putawayFromOriginQty: 2, returnedQty: 1 }).blocked).toBe(
      '이미 2개를 적치하고 1개를 회송해서 취소할 수 없어요'
    );
  });

  it('상자 입고나 적치 말고 다른 이유면 적치 취소를 권하지 않는다', () => {
    expect(text({ ...putaway, source: 'inbound_shipment' }).hint).toBeNull();
    expect(
      text({ ...putaway, cancelBlockReason: 'INSUFFICIENT_ORIGIN_STOCK' }).hint
    ).toBeNull();
  });

  it('서버가 취소할 수 없다고 하면 사유에 맞는 문구를 말한다', () => {
    const blocked = (cancelBlockReason: Line['cancelBlockReason']) =>
      text({ canCancel: false, cancelBlockReason }).blocked;

    expect(blocked('ALREADY_CANCELED')).toBe('이미 취소한 입고예요');
    expect(blocked('INSUFFICIENT_ORIGIN_STOCK')).toBe(
      '받은 자리에 재고가 모자라 취소할 수 없어요'
    );

    for (const reason of [
      'MISSING_ORIGIN_OR_EVENT',
      'NOT_TODAY',
      null,
    ] as const) {
      expect(blocked(reason)).toBe('지금은 취소할 수 없는 입고예요');
    }
  });

  it('서버가 취소 가능 여부를 주지 않으면 막지 않는다', () => {
    expect(text({ canCancel: undefined }).blocked).toBeNull();
  });
});

describe('취소 창의 수량 문구', () => {
  it('빠지는 수량을 말하고 발주 입고면 발주도 말한다', () => {
    expect(cancelEffectText('direct', 1200)).toBe('재고에서 1,200개가 빠져요.');
    expect(cancelEffectText('purchase_order', 3)).toBe(
      '재고와 발주에서 받은 수량이 각각 3개 줄어들어요.'
    );
  });

  it('몇 개까지 되는지 말하고, 바로 선반에 받았으면 선반 이야기를 뺀다', () => {
    const limit = { max: 8, onShelf: false, heldBy: [] };

    expect(limitText(limit, '취소')).toBe(
      '아직 선반에 안 넣은 8개까지 취소할 수 있어요.'
    );
    expect(limitText({ ...limit, onShelf: true }, '회송')).toBe(
      '8개까지 회송할 수 있어요.'
    );
    expect(limitText({ ...limit, max: 0 }, '회송')).toBe(
      '지금은 회송할 수 있는 수량이 없어요.'
    );
  });

  it('작업 중인 주문은 번호와 수량을 적는다', () => {
    expect(
      holdersText([
        { orderNo: 'A-1', quantity: 5 },
        { orderNo: null, quantity: 2 },
      ])
    ).toBe('A-1(5개), 번호 없음(2개)');
  });
});
