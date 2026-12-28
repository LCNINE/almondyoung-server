import { CustomError } from '@/lib/api/customError';
import type { StockEventRowDto } from '@/lib/types/dto/inventory';
import {
  cancelReason,
  daysSinceText,
  eventMemo,
  isCancellable,
  kstToday,
  rangeError,
  transitionLabel,
} from './event-row';

const refused = (statusCode: number, code: string, message: string) =>
  new CustomError({ message, statusCode, response: { code, message } });

const row = (over: Partial<StockEventRowDto> = {}): StockEventRowDto => ({
  id: 'e-1',
  occurredAt: '2026-12-22T01:00:00.000Z',
  type: 'in',
  transitionType: 'RECEIVE',
  skuId: 'sku-1',
  skuName: '필튜브',
  groupName: null,
  locationCode: null,
  locationName: null,
  quantity: 3,
  reason: null,
  actorId: null,
  cancelled: false,
  isReversal: false,
  receiptId: null,
  lineId: null,
  memo: null,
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

describe('transitionLabel', () => {
  it('작업구분을 우리말로 바꾼다', () => {
    expect(transitionLabel('RECEIVE')).toBe('입고');
    expect(transitionLabel('SHIP')).toBe('출고');
    expect(transitionLabel('MOVE')).toBe('이동');
    expect(transitionLabel('SCRAP')).toBe('폐기');
    expect(transitionLabel('ADJUST_UP')).toBe('조정(증가)');
    expect(transitionLabel('ADJUST_DOWN')).toBe('조정(감소)');
  });
});

describe('eventMemo', () => {
  it('취소된 기록과 반대 기록을 메모 앞에 적는다', () => {
    expect(eventMemo(row())).toBe('-');
    expect(eventMemo(row({ reason: '실사 조정' }))).toBe('실사 조정');
    expect(eventMemo(row({ cancelled: true, reason: '실사 조정' }))).toBe(
      '취소됨 · 실사 조정'
    );
    expect(
      eventMemo(
        row({
          isReversal: true,
          reason: 'REVERSAL of 0b6f0d38-6a3a-4a51-9f3e-2b0c9d1e7a10',
        })
      )
    ).toBe('취소 기록');
  });
});

describe('isCancellable', () => {
  it('적치·회송 기록은 이 화면에서 취소하지 않는다', () => {
    const putaway = row({
      type: 'move',
      transitionType: 'MOVE',
      reason: 'putaway_internal_move',
    });
    const returned = row({
      type: 'adjust',
      transitionType: 'ADJUST_DOWN',
      reason: 'RETURN',
    });

    expect(isCancellable(row())).toBe(true);
    expect(isCancellable(putaway)).toBe(false);
    expect(isCancellable(returned)).toBe(false);
    expect(eventMemo(putaway)).toBe('물류앱 적치에서 취소하는 기록이에요');
    expect(eventMemo(returned)).toBe('회송 기록은 취소할 수 없어요');
    expect(eventMemo({ ...putaway, cancelled: true })).toBe('취소됨');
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

describe('입고 회차 기록', () => {
  const received = row({
    receiptId: 'r-1',
    lineId: 'l-1',
    reason: '간편입고',
  });

  it('입고 회차가 만든 기록은 이 화면에서 취소하지 않는다', () => {
    expect(isCancellable(received)).toBe(false);
  });

  it('그 줄의 메모를 보이고 없으면 원래 규칙을 따른다', () => {
    expect(eventMemo({ ...received, memo: '상자 찌그러짐' })).toBe(
      '상자 찌그러짐'
    );
    expect(eventMemo(received)).toBe('간편입고');
  });

  it('취소된 입고는 메모 앞에 취소됨을 적는다', () => {
    expect(
      eventMemo({ ...received, cancelled: true, memo: '상자 찌그러짐' })
    ).toBe('취소됨 · 상자 찌그러짐');
    expect(eventMemo({ ...received, cancelled: true })).toBe(
      '취소됨 · 간편입고'
    );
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
