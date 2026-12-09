import { judgeSellmateWaybillRows, type SellmateWaybillFacts } from './sellmate-waybill.rules';

const facts = (): SellmateWaybillFacts => ({
  ordersByDisplayNo: new Map([
    ['8036', { id: 'so-8036', status: 'shipped' }],
    ['8038', { id: 'so-8038', status: 'shipped' }],
    ['8011', { id: 'so-8011', status: 'cancelled' }],
  ]),
  attachedByTrackingNo: new Map([
    ['537995363953', 'so-8038'],
    ['537995364999', 'so-other'],
  ]),
  wmsTrackingNos: new Set(['537995369001']),
});

describe('judgeSellmateWaybillRows', () => {
  it('붙일 줄·변경 없음·오류 여섯 갈래를 가른다', () => {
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
      [9, 'error', 'TRACKING_TAKEN'],
    ]);
    expect(rows[0]).toMatchObject({ salesOrderId: 'so-8036', carrierCode: 'HANJIN' });
  });

  it('같은 파일에서 한 번호가 두 주문에 걸리면 둘째가 TRACKING_TAKEN', () => {
    const { rows } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995360001' },
        { line: 3, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '537995360001' },
      ],
      facts(),
    );

    expect(rows.map((r) => r.error)).toEqual([null, 'TRACKING_TAKEN']);
  });

  it('WMS 운송장에 잡힌 번호는 붙이지 않고 TRACKING_IN_WMS', () => {
    const { rows, counts } = judgeSellmateWaybillRows(
      [
        { line: 2, orderNo: '20261203-8036', carrier: '한진택배', trackingNo: '537995369001' },
        { line: 3, orderNo: '20261203-8038', carrier: '한진택배', trackingNo: '5379-9536-9001' },
      ],
      facts(),
    );

    expect(rows.map((r) => [r.line, r.verdict, r.error, r.salesOrderId])).toEqual([
      [2, 'error', 'TRACKING_IN_WMS', 'so-8036'],
      [3, 'error', 'TRACKING_IN_WMS', 'so-8038'],
    ]);
    expect(counts).toMatchObject({ attach: 0, error: 2 });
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
