import type { ManualOrderColumnMapping } from '@/lib/api/domains/orders/order-inputs.client';
import { judgeOrders, MAX_ROWS, readOrders, sourcesOf } from './order-sheet';
import type { SheetRow } from './read-sheet';

const TODAY = '2026-12-01';
const VENDOR = '11111111-1111-4111-8111-111111111111';
const VARIANT = '22222222-2222-4222-8222-222222222222';
const mapping: ManualOrderColumnMapping = {
  headerRow: 1,
  columns: {
    orderNo: 'A',
    recipientName: 'B',
    recipientPhone: 'C',
    postalCode: 'D',
    roadAddress: 'E',
    productName: 'F',
    quantity: 'G',
    amount: 'H',
    optionName: 'I',
    orderDate: 'J',
  },
};
const CELLS = [
  'A-1',
  '받는 분',
  '010-0000-0000',
  '01234',
  '예시 주소',
  '예시상품',
  '2',
  '24,000',
  '블랙',
  '',
];
const row = (
  rowNo: number,
  over: Record<number, string> = {},
  extra: Partial<SheetRow> = {}
): SheetRow => ({
  rowNo,
  cells: CELLS.map((cell, i) => over[i] ?? cell),
  copied: new Set(),
  broken: new Set(),
  ...extra,
});
const header = row(1, { 0: '주문번호' });
const read = (...rows: SheetRow[]) =>
  readOrders([header, ...rows], mapping, TODAY);
const judge = (
  rows: SheetRow[],
  product: 'ok' | 'checking' | 'need' = 'ok',
  date = TODAY
) =>
  judgeOrders(read(...rows).orders, {
    productOf: ({ sourceOption }) =>
      product === 'ok' && sourceOption !== '모름'
        ? { kind: 'ok', variantId: VARIANT, label: '우리 상품' }
        : product === 'checking'
          ? { kind: 'checking' }
          : { kind: 'need', text: '상품 선택 필요' },
    vendorId: VENDOR,
    date,
    today: TODAY,
  });

describe('발주서 주문', () => {
  it('주문번호로 묶고 금액은 줄 합계로 저장한다', () => {
    const [order, ...rest] = judge([row(2), row(3, { 6: '3', 7: '10000' })]);

    expect(rest).toEqual([]);
    expect(order.payload).toMatchObject({
      channelOrderId: 'A-1',
      manualVendorId: VENDOR,
      shippingAddress: { detailAddress: '없음' },
      totalAmount: 34000,
      lines: [
        {
          variantId: VARIANT,
          quantity: 2,
          unitPrice: 12000,
          totalPrice: 24000,
        },
        { quantity: 3, unitPrice: 3333, totalPrice: 10000 },
      ],
    });
    expect(order.payload?.orderDate).toBeUndefined();
  });

  it('금액이 비거나 병합해 옮겨 온 값이면 0원이다', () => {
    const [order] = judge([
      row(2),
      row(3, {}, { copied: new Set([7]) }),
      row(4, { 7: '' }),
    ]);

    expect(order.payload?.lines.map((line) => line.totalPrice)).toEqual([
      24000, 0, 0,
    ]);
  });

  it('엑셀이 지운 앞자리 0을 되살린다', () => {
    const { orders } = read(row(2, { 2: '1012345678', 3: '1234' }));

    expect(orders[0].rows[0]).toMatchObject({
      recipientPhone: '01012345678',
      postalCode: '01234',
    });
    expect(
      read(row(2, { 2: '15881234' })).orders[0].rows[0].recipientPhone
    ).toBe('15881234');
  });

  it('같은 주문의 주문 정보가 다르면 저장하지 않는다', () => {
    const [order] = judge([row(2), row(3, { 1: '다른 분' })]);

    expect(order.payload).toBeNull();
    expect(order.judged.map((r) => r.text)).toEqual([
      '2행과 3행의 주문 정보가 다름',
      '2행과 3행의 주문 정보가 다름',
    ]);
  });

  it('행마다 빠진 값과 잘못된 값을 짚는다', () => {
    const text = (over: Record<number, string>) =>
      judge([row(2, over)])[0].judged[0].text;

    expect(text({ 3: '' })).toBe('우편번호 없음');
    expect(text({ 6: '0' })).toBe('수량 확인 필요');
    expect(text({ 6: '1.5' })).toBe('수량 확인 필요');
    expect(text({ 7: '무료' })).toBe('금액 확인 필요');
    expect(text({ 9: '2026-12-02' })).toBe('주문일자 확인 필요');
    expect(text({ 9: '2026-13-40' })).toBe('주문일자 확인 필요');
    expect(text({ 5: '' })).toBe('상품명 없음');
  });

  it('지수로 바뀐 주문번호와 빈 주문번호는 다른 행과 묶지 않는다', () => {
    const { orders } = read(
      row(2, {}, { broken: new Set([0]) }),
      row(3, {}, { broken: new Set([0]) }),
      row(4, { 0: '' })
    );

    expect(orders.map((order) => order.rows[0].issues[0])).toEqual([
      '주문번호가 지수로 바뀜',
      '주문번호가 지수로 바뀜',
      '주문번호 없음',
    ]);
  });

  it('상품을 못 찾은 줄이 하나라도 있으면 그 주문은 저장하지 않는다', () => {
    const [order] = judge([row(2), row(3, { 8: '모름' })]);

    expect(order.payload).toBeNull();
    expect(order.judged.map((r) => r.state)).toEqual(['wait', 'need']);
    expect(judge([row(2)], 'checking')[0].payload).toBeNull();
  });

  it('파일의 주문일자를 먼저 쓰고 없으면 화면의 날짜를 쓴다', () => {
    const dateOf = (over: Record<number, string>, date = TODAY) =>
      judge([row(2, over)], 'ok', date)[0].payload?.orderDate;

    expect(dateOf({ 9: '2026.11.30 10:00' })).toBe('2026-11-30T00:00:00+09:00');
    expect(dateOf({ 9: '20261130' })).toBe('2026-11-30T00:00:00+09:00');
    expect(dateOf({}, '2026-11-29')).toBe('2026-11-29T00:00:00+09:00');
  });

  it('제목 줄과 설정한 열이 모두 빈 행은 건너뛴다', () => {
    const blank = row(3);
    blank.cells = [...Array<string>(12).fill(''), '비고'];

    expect(read(row(2), blank).orders).toHaveLength(1);
    expect(read().problem).toContain('주문 행이 없습니다');
  });

  it('행이 너무 많으면 거절한다', () => {
    const rows = Array.from({ length: MAX_ROWS + 1 }, (_, i) => row(i + 2));

    expect(read(...rows).problem).toContain('5,000행');
  });

  it('상품 조회는 같은 상품명과 옵션을 한 번만 묻는다', () => {
    const { orders } = read(
      row(2),
      row(3, { 0: 'A-2' }),
      row(4, { 0: 'A-3', 8: '' }),
      row(5, { 0: 'A-4', 5: '가'.repeat(256) })
    );

    expect(sourcesOf(orders)).toEqual([
      { sourceName: '예시상품', sourceOption: '블랙' },
      { sourceName: '예시상품', sourceOption: '' },
    ]);
  });
});

it.each([
  ['금액', { 7: '#VALUE!' }],
  ['수령자', { 1: '#N/A' }],
])(
  '%s 칸의 엑셀 오류 값은 저장하지 않는다',
  (_, over: Record<number, string>) => {
    const { orders } = read(row(2, over));

    expect(orders[0].rows[0].issues[0]).toBe('엑셀 오류 값 있음');
  }
);
