import {
  INBOUND_SHIPMENT_CANCEL_NOTICE,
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
    expect(receiptLineName({ groupName: '핑크', skuName: '핑크' })).toBe('핑크');
  });

  it('이름을 모르면 null', () => {
    expect(receiptLineName({})).toBeNull();
  });
});

describe('receiptLineCancelText', () => {
  const line = (
    over: Partial<Parameters<typeof receiptLineCancelText>[0]> = {}
  ): Parameters<typeof receiptLineCancelText>[0] => ({
    quantity: 3,
    putawayFromOriginQty: 0,
    returnedQty: 0,
    source: 'direct',
    skuName: '핑크',
    groupName: '필튜브',
    ...over,
  });

  const putaway: Partial<Parameters<typeof receiptLineCancelText>[0]> = {
    putawayFromOriginQty: 2,
    canCancel: false,
    cancelBlockReason: 'PUTAWAY_EXISTS',
  };

  it('무엇을 몇 개 취소하는지와 재고에서 빠지는 수량을 말한다', () => {
    expect(receiptLineCancelText(line())).toEqual({
      subject: '필튜브 핑크 3개',
      effect: '재고에서 3개가 빠져요.',
      blocked: null,
      hint: null,
    });
  });

  it('발주 입고면 발주가 다시 받을 수 있는 상태로 돌아간다고 말한다', () => {
    expect(
      receiptLineCancelText(line({ source: 'purchase_order' })).effect
    ).toBe('재고에서 3개가 빠지고, 발주는 다시 받을 수 있는 상태로 돌아가요.');
  });

  it('상품명이 없거나 옵션명과 같으면 이름을 한 번만 적고 모르면 수량만 적는다', () => {
    expect(receiptLineCancelText(line({ groupName: null })).subject).toBe(
      '핑크 3개'
    );
    expect(receiptLineCancelText(line({ groupName: '핑크' })).subject).toBe(
      '핑크 3개'
    );
    expect(
      receiptLineCancelText(line({ groupName: undefined, skuName: undefined }))
        .subject
    ).toBe('3개');
  });

  it('적치·회송한 수량이 있으면 있는 것만 말하고 재고 안내는 뺀다', () => {
    expect(receiptLineCancelText(line(putaway))).toEqual({
      subject: '필튜브 핑크 3개',
      effect: null,
      blocked: '이미 2개를 적치해서 취소할 수 없어요',
      hint: PUTAWAY_CANCEL_HINT,
    });
    expect(receiptLineCancelText(line({ returnedQty: 1 })).blocked).toBe(
      '이미 1개를 회송해서 취소할 수 없어요'
    );
    expect(
      receiptLineCancelText(line({ putawayFromOriginQty: 2, returnedQty: 1 }))
        .blocked
    ).toBe('이미 2개를 적치하고 1개를 회송해서 취소할 수 없어요');
  });

  it('적치를 되돌려도 취소할 수 없는 입고에는 적치 취소를 권하지 않는다', () => {
    expect(
      receiptLineCancelText(line({ ...putaway, returnedQty: 1 })).hint
    ).toBeNull();
    expect(
      receiptLineCancelText(
        line({ ...putaway, source: 'inbound_shipment' })
      ).hint
    ).toBeNull();
  });

  it('적치 말고 다른 이유로 막혔으면 적치 취소를 권하지 않는다', () => {
    expect(
      receiptLineCancelText(
        line({ ...putaway, cancelBlockReason: 'INSUFFICIENT_ORIGIN_STOCK' })
      ).hint
    ).toBeNull();
  });

  it('선적 입고는 재고 안내를 하지 않는다', () => {
    expect(
      receiptLineCancelText(line({ source: 'inbound_shipment' })).effect
    ).toBeNull();
  });

  it('큰 수량은 자릿수를 끊어 적는다', () => {
    expect(receiptLineCancelText(line({ quantity: 1200 })).effect).toBe(
      '재고에서 1,200개가 빠져요.'
    );
  });

  it('서버가 취소할 수 없다고 하면 사유에 맞는 문구를 말하고 재고 안내는 뺀다', () => {
    const blocked = (
      cancelBlockReason: Parameters<
        typeof receiptLineCancelText
      >[0]['cancelBlockReason']
    ) => receiptLineCancelText(line({ canCancel: false, cancelBlockReason }));

    expect(blocked('ALREADY_CANCELED')).toEqual({
      subject: '필튜브 핑크 3개',
      effect: null,
      blocked: '이미 취소한 입고예요',
      hint: null,
    });
    expect(blocked('INSUFFICIENT_ORIGIN_STOCK').blocked).toBe(
      '받은 자리에 재고가 모자라 취소할 수 없어요'
    );
    expect(blocked('MISSING_ORIGIN_OR_EVENT').blocked).toBe(
      '지금은 취소할 수 없는 입고예요'
    );
    expect(blocked('NOT_TODAY').blocked).toBe('지금은 취소할 수 없는 입고예요');
    expect(blocked(null).blocked).toBe('지금은 취소할 수 없는 입고예요');
  });

  it('적치·회송 수량 문구가 서버 사유보다 먼저다', () => {
    expect(
      receiptLineCancelText(
        line({
          putawayFromOriginQty: 2,
          canCancel: false,
          cancelBlockReason: 'PUTAWAY_EXISTS',
        })
      ).blocked
    ).toBe('이미 2개를 적치해서 취소할 수 없어요');
  });

  it('서버가 취소 가능 여부를 주지 않으면 막지 않는다', () => {
    expect(
      receiptLineCancelText(line({ canCancel: undefined })).blocked
    ).toBeNull();
  });
});
