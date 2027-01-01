import { judgeSellmateWaybillRows, waybillPairKey, type SellmateWaybillFacts } from './sellmate-waybill.rules';

const facts = (): SellmateWaybillFacts => ({
  ordersByDisplayNo: new Map([
    ['8036', { id: 'so-8036', status: 'shipped' }],
    ['8038', { id: 'so-8038', status: 'shipped' }],
    ['8011', { id: 'so-8011', status: 'cancelled' }],
  ]),
  attachedPairs: new Set([waybillPairKey('537995363953', 'so-8038'), waybillPairKey('537995364999', 'so-other')]),
  ordersWithWmsWaybill: new Set(),
  voidedPairs: new Set(),
  liveWmsTrackingNos: new Set(),
});

describe('judgeSellmateWaybillRows', () => {
  it('붙일 줄·변경 없음·오류 다섯 갈래를 가른다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' },
        { line: 3, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995363953' },
        { line: 4, orderNo: '20261203-8050', carrier: '한진택배', trackingNo: '' },
        { line: 5, orderNo: '주문번호없음', carrier: '한진택배', trackingNo: '537995364100' },
        { line: 6, orderNo: '20261203-7999', carrier: '한진택배', trackingNo: '537995364208' },
        { line: 7, orderNo: '20261203-8011', carrier: '한진택배', trackingNo: '537995364011' },
        { line: 8, orderNo: '20261203-8036', carrier: '번개택배', trackingNo: '111' },
        { line: 9, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995364999' },
      ],
      facts(),
    );

    expect(rows.map((r) => [r.line, r.verdict, r.error])).toEqual([
      [2, 'attach', null],
      [3, 'unchanged', null],
      [4, 'error', 'TRACKING_MISSING'],
      [5, 'error', 'ORDER_NO_UNREADABLE'],
      [6, 'error', 'ORDER_NOT_FOUND'],
      [7, 'error', 'ORDER_CANCELLED'],
      [8, 'error', 'CARRIER_UNKNOWN'],
      [9, 'attach', null],
    ]);
    expect(rows[0]).toMatchObject({ salesOrderId: 'so-8036', carrierCode: 'HANJIN' });
  });

  it('같은 송장 줄은 상품을 합치고, 상품을 못 읽은 줄이 섞이면 비운다', () => {
    const pen = { productName: '펜', option: '', quantity: 1 };
    const ink = { productName: '색소', option: '블랙', quantity: 2 };
    const row = { orderNo: '20261203-8036', carrier: '한진택배' };
    const { rows } = judgeSellmateWaybillRows(
      [
        { ...row, line: 2, trackingNo: '1', items: [pen] },
        { ...row, line: 3, trackingNo: '1', items: [ink] },
        { ...row, line: 4, trackingNo: '2', items: [pen] },
        { ...row, line: 5, trackingNo: '2' },
      ],
      facts(),
    );

    expect(rows.map((r) => r.items)).toEqual([[pen, ink], undefined]);
  });

  it('합포장 — 같은 파일에서 한 번호가 두 주문에 걸리면 둘 다 붙인다', () => {
    const { rows, counts } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995360001' },
        { line: 3, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995360001' },
      ],
      facts(),
    );

    expect(rows.map((r) => [r.verdict, r.salesOrderId])).toEqual([
      ['attach', 'so-8036'],
      ['attach', 'so-8038'],
    ]);
    expect(counts).toEqual({ orders: 2, waybills: 2, attach: 2, unchanged: 0, error: 0 });
  });

  it('합포장 — 다른 주문에 이미 붙은 번호도 이 주문에 붙인다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363953' }],
      facts(),
    );

    expect(rows[0]).toMatchObject({ verdict: 'attach', error: null, salesOrderId: 'so-8036' });
  });

  it('다른 주문에서 살아 있는 WMS 송장 번호는 TRACKING_IN_WMS 로 막는다', () => {
    const base = facts();
    const { rows } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '5379-9536-9001' },
        { line: 3, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995369002' },
      ],
      { ...base, liveWmsTrackingNos: new Set(['537995369001']) },
    );

    expect(rows.map((r) => [r.line, r.verdict, r.error])).toEqual([
      [2, 'error', 'TRACKING_IN_WMS'],
      [3, 'attach', null],
    ]);
    expect(rows[0].salesOrderId).toBe('so-8036');
  });

  it('이미 이 주문에 붙은 번호는 WMS 번호와 같아도 그대로 둔다', () => {
    const base = facts();
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995363953' }],
      { ...base, liveWmsTrackingNos: new Set(['537995363953']) },
    );

    expect(rows[0]).toMatchObject({ verdict: 'unchanged', error: null });
  });

  it('대한통운은 CJ 로 읽는다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier: '대한통운', trackingNo: '687412093315' }],
      facts(),
    );

    expect(rows[0].carrierCode).toBe('CJ');
  });

  it('counts 는 중복 줄을 빼고 센다', () => {
    const { rows, counts } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' },
        { line: 3, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' },
        { line: 4, orderNo: '20261203-8036', carrier: '로젠택배', trackingNo: '45731120061' },
        { line: 5, orderNo: '20261203-7999', carrier: '한진택배', trackingNo: '537995364208' },
      ],
      facts(),
    );

    expect(rows).toHaveLength(3);
    expect(counts).toEqual({ orders: 1, waybills: 3, attach: 2, unchanged: 0, error: 1 });
  });

  it('같은 주문의 다른 표기는 한 줄로 묶는다', () => {
    const { counts } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '#8036', carrier: '한진택배', trackingNo: '537995363920' },
        { line: 3, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' },
      ],
      facts(),
    );

    expect(counts).toEqual({ orders: 1, waybills: 1, attach: 1, unchanged: 0, error: 0 });
  });

  it.each(['constructor', '__proto__', 'toString'])('택배사 %s 는 CARRIER_UNKNOWN', (carrier) => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier, trackingNo: '537995363920' }],
      facts(),
    );

    expect(rows[0]).toMatchObject({ verdict: 'error', error: 'CARRIER_UNKNOWN', carrierCode: null });
  });

  it('취소가 택배사 오류보다 먼저다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8011', carrier: '번개택배', trackingNo: '537995364011' }],
      facts(),
    );

    expect(rows[0].error).toBe('ORDER_CANCELLED');
  });

  it('송장번호의 하이픈·공백은 지운다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: ' 5379-9536-3953 ' }],
      facts(),
    );

    expect(rows[0]).toMatchObject({ trackingNo: '537995363953', verdict: 'unchanged' });
  });
});

describe('WMS 송장이 붙은 주문', () => {
  const withWms = (): SellmateWaybillFacts => ({ ...facts(), ordersWithWmsWaybill: new Set(['so-8036', 'so-8038']) });

  it('새 번호는 붙이지 않는다', () => {
    const { rows, counts } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' }],
      withWms(),
    );

    expect(rows.map((r) => [r.verdict, r.error, r.salesOrderId])).toEqual([
      ['error', 'ORDER_HAS_WMS_WAYBILL', 'so-8036'],
    ]);
    expect(counts.attach).toBe(0);
  });

  it('이미 붙은 같은 번호를 다시 올리면 변경 없음으로 둔다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995363953' }],
      withWms(),
    );

    expect(rows.map((r) => [r.verdict, r.error])).toEqual([['unchanged', null]]);
  });

  it('WMS 송장이 없는 주문은 그대로 붙인다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995363920' }],
      facts(),
    );

    expect(rows.map((r) => r.verdict)).toEqual(['attach']);
  });
});

describe('무효가 된 번호', () => {
  const withVoided = (): SellmateWaybillFacts => ({
    ...facts(),
    voidedPairs: new Set([waybillPairKey('537995363920', 'so-8036')]),
  });

  it('그 주문에는 업로드로 다시 붙이지 않는다', () => {
    const { rows, counts } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '5379-9536-3920' }],
      withVoided(),
    );

    expect(rows.map((r) => [r.verdict, r.error, r.salesOrderId])).toEqual([['error', 'TRACKING_VOIDED', 'so-8036']]);
    expect(counts.attach).toBe(0);
  });

  it('다른 주문에서 무효가 된 번호는 이 주문에 붙인다', () => {
    const { rows } = judgeSellmateWaybillRows(
      [{ line: 2, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995363920' }],
      withVoided(),
    );

    expect(rows.map((r) => [r.verdict, r.error])).toEqual([['attach', null]]);
  });
});
