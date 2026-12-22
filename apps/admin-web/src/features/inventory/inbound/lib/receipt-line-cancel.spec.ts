import {
  INBOUND_SHIPMENT_CANCEL_NOTICE,
  receiptLineCancelRoute,
  receiptLineName,
} from './receipt-line-cancel';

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
    expect(INBOUND_SHIPMENT_CANCEL_NOTICE).toContain('물류 앱');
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
