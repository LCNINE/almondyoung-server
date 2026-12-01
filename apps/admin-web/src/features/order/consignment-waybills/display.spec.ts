import { CustomError } from '@/lib/api/customError';
import type { ConsignmentWaybillRow } from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  addDays,
  defaultPeriod,
  groupByShipment,
  numberText,
  periodQuery,
  rangeText,
  seoulToday,
  waybillErrorText,
} from './display';

const row = (
  over: Partial<ConsignmentWaybillRow> = {}
): ConsignmentWaybillRow => ({
  dispatchAttemptId: 'a1',
  attemptNo: 1,
  shipmentId: 's1',
  shipmentStatus: 'shipped',
  carrier: 'hanjin',
  trackingNo: '100000000001',
  dispatchedAt: '2026-01-05T03:00:00.000Z',
  number: { state: 'current' },
  pickup: 'scanned',
  ...over,
});

describe('기간', () => {
  it('오늘은 한국 날짜다 — UTC 로는 전날 15시여도', () => {
    expect(seoulToday(new Date('2026-01-04T15:30:00Z'))).toBe('2026-01-05');
  });

  it('기본 기간은 오늘 포함 7일이다', () => {
    expect(defaultPeriod(new Date('2026-01-04T15:30:00Z'))).toEqual({
      fromDate: '2025-12-30',
      toDate: '2026-01-05',
    });
  });

  it('끝 날을 포함하도록 다음 날 0시(한국)까지로 보낸다', () => {
    expect(periodQuery('2026-01-01', '2026-01-07')).toEqual({
      ok: true,
      from: '2026-01-01T00:00:00+09:00',
      to: '2026-01-08T00:00:00+09:00',
    });
  });

  it('하루만 골라도 된다', () => {
    expect(periodQuery('2026-01-01', '2026-01-01')).toMatchObject({
      ok: true,
      to: '2026-01-02T00:00:00+09:00',
    });
  });

  it('31일까지는 되고 32일은 거절한다', () => {
    expect(periodQuery('2026-01-01', '2026-01-31').ok).toBe(true);
    expect(periodQuery('2026-01-01', '2026-02-01')).toEqual({
      ok: false,
      message: expect.stringContaining('31일'),
    });
  });

  it('거꾸로 된 기간·빈 날짜를 거절한다', () => {
    expect(periodQuery('2026-01-02', '2026-01-01').ok).toBe(false);
    expect(periodQuery('', '2026-01-01').ok).toBe(false);
  });

  it('달·해를 넘겨 날짜를 더한다', () => {
    expect(addDays('2025-12-31', 1)).toBe('2026-01-01');
  });
});

describe('상자별 묶기', () => {
  it('서버 순서를 지키고, 한 상자의 옛·현재 번호를 한 묶음에 둔다', () => {
    const groups = groupByShipment([
      row({
        dispatchAttemptId: 'a1',
        shipmentId: 's2',
        number: { state: 'old', reason: 'recalled' },
      }),
      row({ dispatchAttemptId: 'a2', shipmentId: 's2' }),
      row({
        dispatchAttemptId: 'a3',
        shipmentId: 's1',
        number: { state: 'old', reason: 'waybill_not_used' },
      }),
    ]);

    expect(groups.map((g) => g.shipmentId)).toEqual(['s2', 's1']);
    expect(groups[0].attempts.map((a) => a.dispatchAttemptId)).toEqual([
      'a1',
      'a2',
    ]);
    expect(groups.map((g) => g.hasCurrent)).toEqual([true, false]);
  });
});

describe('번호 문구', () => {
  it.each([
    [{ state: 'current' as const }, '현재 번호'],
    [
      { state: 'old' as const, reason: 'recalled' as const },
      '옛 번호 · 출고를 되돌림',
    ],
    [
      { state: 'old' as const, reason: 'waybill_not_used' as const },
      '옛 번호 · 쓰지 않는 송장',
    ],
  ])('%j → %s', (number, text) => {
    expect(numberText(row({ number }))).toBe(text);
  });
});

describe('범위 문구', () => {
  it('보이는 상자 범위를 센다', () => {
    expect(rangeText(120, 50, 50)).toBe('전체 120개 상자 중 51–100');
    expect(rangeText(120, 150, 0)).toBe('전체 120개 상자');
  });
});

describe('오류 문구', () => {
  it.each([
    [403, '권한'],
    [404, '화주를 찾지 못했어요'],
    [400, '조회 조건을 확인해 주세요 — 기간이 너무 길어요'],
    [500, '불러오지 못했어요'],
  ])('%i', (statusCode, text) => {
    const error = new CustomError({
      message: '기간이 너무 길어요',
      statusCode,
    });

    expect(waybillErrorText(error)).toContain(text);
  });

  it('알 수 없는 오류도 0건처럼 말하지 않는다', () => {
    expect(waybillErrorText(new Error('x'))).toContain('불러오지 못했어요');
  });
});
