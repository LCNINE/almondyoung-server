import type {
  InboundReceiptHistoryLineDto,
  InboundWorkLogDto,
} from '@/lib/types/dto/inventory';
import {
  isCanceledLine,
  lineStateText,
  SOURCE_LABELS,
  workLogRows,
} from './receipt-text';

const line = (
  over: Partial<InboundReceiptHistoryLineDto> = {}
): InboundReceiptHistoryLineDto => ({
  id: 'l-1',
  receiptId: 'r-1',
  skuId: 'sku-1',
  quantity: 5,
  originLocationId: 'loc-1',
  originLocationCode: 'INBOUND',
  isStagingOrigin: true,
  pendingQty: 5,
  eventId: 'e-1',
  memo: null,
  returnedQty: 0,
  canceledQty: 0,
  putawayFromOriginQty: 0,
  source: 'direct',
  skuName: '5ml',
  groupName: '스피드 글루',
  createdAt: '2026-12-28T01:15:00.000Z',
  updatedAt: '2026-12-28T01:15:00.000Z',
  ...over,
});

const shelf = { isStagingOrigin: false, originLocationCode: 'Z-02-09' };

const log = (over: Partial<InboundWorkLogDto> = {}): InboundWorkLogDto => ({
  id: 'w-1',
  type: 'INBOUND',
  timestamp: '2026-12-28T01:15:00.000Z',
  receiptId: 'r-1',
  lineId: null,
  skuId: null,
  warehouseId: 'w',
  fromLocationId: null,
  toLocationId: null,
  quantity: 5,
  method: 'simple',
  reason: null,
  eventId: null,
  canceledAt: null,
  skuName: null,
  fromLocationName: null,
  toLocationName: '입고존',
  ...over,
});

describe('lineStateText', () => {
  it.each([
    ['전부 취소', { canceledQty: 5, pendingQty: 0 }, '5개 · 취소됨'],
    ['전부 회송', { returnedQty: 5, pendingQty: 0 }, '5개 · 모두 회송함'],
    ['선반에 바로 입고', shelf, '5개 · Z-02-09 선반에 넣음'],
    ['입고존에 남음', {}, '5개 · 아직 선반에 안 넣었어요'],
    [
      '일부 적치',
      { putawayFromOriginQty: 2, pendingQty: 3 },
      '5개 · 2개 넣음 · 3개는 아직 선반에 안 넣었어요',
    ],
    [
      '다 넣음',
      { putawayFromOriginQty: 5, pendingQty: 0 },
      '5개 · 선반에 모두 넣음',
    ],
  ])('%s', (_name, over, expected) => {
    expect(lineStateText(line(over))).toBe(expected);
  });

  it('일부 회송은 수량 바로 뒤에 적는다', () => {
    expect(lineStateText(line({ returnedQty: 2, pendingQty: 3 }))).toBe(
      '5개 · 2개 회송 · 아직 선반에 안 넣었어요'
    );
    expect(lineStateText(line({ ...shelf, returnedQty: 2 }))).toBe(
      '5개 · 2개 회송 · Z-02-09 선반에 넣음'
    );
  });

  it('일부 취소는 취소한 수량만 적는다', () => {
    expect(lineStateText(line({ canceledQty: 2, pendingQty: 3 }))).toBe(
      '5개 · 2개 취소 · 아직 선반에 안 넣었어요'
    );
    expect(lineStateText(line({ ...shelf, canceledQty: 2 }))).toBe(
      '5개 · 2개 취소 · Z-02-09 선반에 넣음'
    );
    expect(
      lineStateText(line({ canceledQty: 2, returnedQty: 3, pendingQty: 0 }))
    ).toBe('5개 · 2개 취소 · 3개 회송');
  });

  it('선반 이름을 모르면 수량만 적는다', () => {
    expect(
      lineStateText(line({ isStagingOrigin: false, originLocationCode: null }))
    ).toBe('5개');
  });
});

it('전부 취소한 줄만 취소한 줄로 본다', () => {
  expect(isCanceledLine(line({ canceledQty: 5 }))).toBe(true);
  expect(isCanceledLine(line({ canceledQty: 2 }))).toBe(false);
  expect(isCanceledLine(line())).toBe(false);
});

it('들어온 곳 이름', () => {
  expect(SOURCE_LABELS).toEqual({
    direct: '직접 입고',
    purchase_order: '발주 입고',
    inbound_shipment: '선적 상자 입고',
  });
});

describe('workLogRows', () => {
  it('오래된 것부터 한글로 적는다', () => {
    const rows = workLogRows(
      [
        log({
          id: 'w-2',
          type: 'PUTAWAY',
          timestamp: '2026-12-28T01:50:00.000Z',
          skuName: '5ml',
          quantity: 2,
          fromLocationName: '입고존',
          toLocationName: 'A-01-02',
        }),
        log(),
      ],
      [line()]
    );

    expect(rows).toEqual([
      {
        id: 'w-1',
        at: '2026-12-28 10:15',
        work: '입고',
        name: '5ml',
        quantity: 5,
        shelf: '입고존',
      },
      {
        id: 'w-2',
        at: '2026-12-28 10:50',
        work: '적치',
        name: '5ml',
        quantity: 2,
        shelf: 'A-01-02',
      },
    ]);
  });

  it('상품이 여럿인 입고 로그는 상품 수를 적고 선반을 모르면 -', () => {
    const [row] = workLogRows(
      [log({ toLocationName: null })],
      [
        line(shelf),
        line({ ...shelf, id: 'l-2' }),
        line({ ...shelf, id: 'l-3' }),
      ]
    );

    expect(row).toMatchObject({ name: '상품 3개', shelf: '-' });
  });

  it('상품이 하나면 입고 로그의 빈 선반을 그 줄의 자리로 채운다', () => {
    const [row] = workLogRows([log({ toLocationName: null })], [line(shelf)]);

    expect(row.shelf).toBe('Z-02-09');
  });

  it('되돌린 적치를 알린다', () => {
    const [row] = workLogRows(
      [log({ type: 'PUTAWAY', canceledAt: '2026-12-28T02:00:00.000Z' })],
      [line()]
    );

    expect(row.work).toBe('적치(취소됨)');
  });

  it.each<[InboundWorkLogDto['type'], string]>([
    ['RETURN', '회송'],
    ['CANCEL', '취소'],
  ])('%s 는 빠져나간 자리를 적는다', (type, work) => {
    const [row] = workLogRows(
      [log({ type, fromLocationName: 'B-09-08', toLocationName: null })],
      [line()]
    );

    expect(row).toMatchObject({ work, shelf: 'B-09-08' });
  });
});
