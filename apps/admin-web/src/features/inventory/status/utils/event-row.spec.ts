import { CustomError } from '@/lib/api/customError';
import type { StockEventRowDto } from '@/lib/types/dto/inventory';
import {
  amountText,
  cancelBlock,
  cancelReason,
  daysSinceText,
  isCancellable,
  kstToday,
  quantityText,
  rangeError,
  signOf,
  workLabel,
} from './event-row';

const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });

const row = (over: Partial<StockEventRowDto> = {}): StockEventRowDto => ({
  id: 'e-1',
  occurredAt: '2026-12-22T01:00:00.000Z',
  recordedAt: '2026-12-22T01:00:01.000Z',
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '필튜브',
  groupName: null,
  barcode: null,
  supplierId: null,
  supplierName: null,
  warehouseId: 'w-1',
  warehouseName: '부천 창고',
  locationCode: null,
  locationName: null,
  direction: 'in',
  quantity: 3,
  reason: null,
  actorId: null,
  receiptId: null,
  lineId: null,
  source: null,
  memo: null,
  noteStatus: 'none',
  hasNote: false,
  editable: false,
  lastEditId: null,
  ...over,
});

describe('kstToday', () => {
  afterEach(() => jest.useRealTimers());

  it('한국 날짜로 오늘을 준다', () => {
    jest.useFakeTimers({ now: new Date('2026-12-21T15:30:00.000Z') });

    expect(kstToday()).toBe('2026-12-22');
  });
});

describe('rangeError', () => {
  it('시작일이 종료일보다 늦으면 막는다', () => {
    expect(rangeError('2026-12-31', '2026-12-01')).toBe(
      '시작일이 종료일보다 늦어요'
    );
  });

  it('시작일을 넣어 92일까지 볼 수 있다', () => {
    expect(rangeError('2026-10-01', '2026-12-31')).toBe('');
    expect(rangeError('2026-10-01', '2027-01-01')).toBe(
      '기간은 92일까지 볼 수 있어요'
    );
  });

  it('하루는 볼 수 있고 빈 날짜는 막는다', () => {
    expect(rangeError('2026-12-22', '2026-12-22')).toBe('');
    expect(rangeError('', '2026-12-22')).toBe('기간을 넣어 주세요');
  });
});

describe('workLabel', () => {
  it.each([
    [{ transitionType: 'RECEIVE' }, '입고'],
    [{ transitionType: 'SHIP', type: 'out' }, '출고'],
    [{ transitionType: 'MOVE', type: 'move' }, '이동'],
    [{ transitionType: 'SCRAP', type: 'adjust' }, '폐기'],
    [{ transitionType: 'ADJUST_UP', type: 'adjust' }, '재고 조정'],
    [{ transitionType: 'ADJUST_DOWN', type: 'adjust' }, '재고 조정'],
    [{ transitionType: 'ADJUST_DOWN', type: 'out', reason: '출고' }, '출고'],
    [
      { transitionType: 'ADJUST_DOWN', type: 'adjust', reason: 'RETURN' },
      '회송',
    ],
  ] as const)('%j 는 %s 로 보인다', (over, label) => {
    expect(workLabel(row(over))).toBe(label);
  });
});

describe('수량과 금액', () => {
  it('늘면 +, 줄면 - 를 붙인다', () => {
    const added = row({ quantity: 1200, amount: 6000000 });
    const taken = row({
      type: 'out',
      direction: 'out',
      quantity: -1,
      amount: -7000,
    });

    expect([quantityText(added), amountText(added), signOf(added)]).toEqual([
      '+1,200개',
      '+6,000,000원',
      '+',
    ]);
    expect([quantityText(taken), amountText(taken), signOf(taken)]).toEqual([
      '-1개',
      '-7,000원',
      '-',
    ]);
  });

  it('이동은 부호가 없고, 단가를 모르거나 못 보면 금액은 - 다', () => {
    const moved = row({ type: 'move', direction: 'move', quantity: 2 });

    expect([quantityText(moved), amountText(moved)]).toEqual(['2개', '-']);
    expect(amountText(row({ amount: null }))).toBe('-');
    expect(amountText(row())).toBe('-');
  });

  it('다른 창고에서 들어온 이동은 원가를 못 봐도 + 다', () => {
    const arrived = row({ type: 'move', direction: 'in', quantity: 2 });

    expect(quantityText(arrived)).toBe('+2개');
    expect(quantityText({ ...arrived, amount: null })).toBe('+2개');
    expect(quantityText({ ...arrived, amount: 7000 })).toBe('+2개');
  });

  it('원가가 0원이면 0원으로 보인다', () => {
    expect(amountText(row({ amount: 0 }))).toBe('+0원');
  });
});

describe('isCancellable', () => {
  it.each([
    [
      '적치',
      {
        type: 'move',
        transitionType: 'MOVE',
        reason: 'putaway_internal_move',
      },
      '물류앱 적치에서 취소하는 기록이에요',
    ],
    [
      '회송',
      { type: 'adjust', transitionType: 'ADJUST_DOWN', reason: 'RETURN' },
      '회송 기록은 취소할 수 없어요',
    ],
    [
      '송장 출고',
      { type: 'out', transitionType: 'SHIP' },
      '송장 발송으로 나간 기록은 여기서 취소할 수 없어요',
    ],
    [
      '입고 회차',
      { receiptId: 'r-1', lineId: 'l-1', source: 'direct', editable: true },
      '입고 상세에서 취소하는 기록이에요',
    ],
  ] as const)('%s 기록은 이 화면에서 취소하지 않는다', (_, over, why) => {
    expect(isCancellable(row(over))).toBe(false);
    expect(cancelBlock(row(over))).toBe(why);
  });

  it('재고 조정, 재고 이동, 출고 창에서 뺀 기록은 취소할 수 있다', () => {
    const kinds = [
      row({ type: 'adjust', transitionType: 'ADJUST_UP', editable: true }),
      row({ type: 'move', transitionType: 'MOVE', reason: '재고 이동' }),
      row({ type: 'out', transitionType: 'ADJUST_DOWN', reason: '출고' }),
    ];

    expect(kinds.map(isCancellable)).toEqual([true, true, true]);
  });
});

describe('cancelReason', () => {
  it('서버가 거절한 이유를 우리말로 보인다', () => {
    expect(
      cancelReason(
        refused(
          409,
          'STOCK_EVENT_ALREADY_REVERSED',
          'Event e-1 has already been reversed'
        )
      )
    ).toBe('이미 취소된 기록이에요');
    expect(
      cancelReason(
        refused(
          409,
          'SHIPMENT_DISPATCH_REVERSAL_REQUIRES_RECALL',
          'Shipment dispatch events can only be reversed through the exact recall operation'
        )
      )
    ).toBe('송장 발송으로 나간 기록은 여기서 취소할 수 없어요');
    expect(cancelReason(refused(403, 'FORBIDDEN', 'Forbidden'))).toBe(
      '취소할 권한이 없어요'
    );
    expect(
      cancelReason(refused(400, 'Bad Request', 'Event e-1 not found'))
    ).toBe('기록을 찾지 못했어요. 목록을 새로 불러와 확인해 주세요');
    expect(
      cancelReason(
        refused(
          400,
          'Bad Request',
          'PENDING/VOIDED 이벤트는 역분개할 수 없습니다.'
        )
      )
    ).toBe('이미 상태가 바뀐 기록이라 취소할 수 없어요');
    expect(
      cancelReason(
        refused(
          409,
          'CONFLICT',
          '다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요'
        )
      )
    ).toBe('다른 사람이 먼저 고쳤어요. 새로 불러온 뒤 다시 해 주세요');
    expect(cancelReason(refused(400, 'Bad Request', 'Something else'))).toBe(
      '서버가 거절해 취소하지 못했어요. 목록을 새로 불러와 확인해 주세요'
    );
    expect(
      cancelReason(
        refused(409, 'INBOUND_ORIGIN_STOCK_INCONSISTENT', 'inconsistent')
      )
    ).toBe(
      '입고 대기·출고 작업 수량이 현재재고와 맞지 않아요. 관리자에게 문의해 주세요'
    );
  });

  it('응답을 모르면 취소됐는지 확인하지 못했다고 한다', () => {
    const unknown =
      '응답을 받지 못해 취소됐는지 확인하지 못했어요. 목록을 새로 불러와 확인해 주세요';

    expect(cancelReason(refused(503, 'UNAVAILABLE', 'down'))).toBe(unknown);
    expect(cancelReason(refused(408, 'TIMEOUT', 'timeout'))).toBe(unknown);
    expect(cancelReason(new Error('Network Error'))).toBe(unknown);
  });
});

describe('daysSinceText', () => {
  it('한국 날짜로 지난 날을 센다', () => {
    const today = '2026-12-28';

    expect(daysSinceText('2026-12-27T15:00:00.000Z', today)).toBe('오늘');
    expect(daysSinceText('2026-12-27T14:59:00.000Z', today)).toBe('1일');
    expect(daysSinceText('2026-12-23T02:05:00.000Z', today)).toBe('5일');
  });
});
