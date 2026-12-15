import { CustomError } from '@/lib/api/customError';
import type {
  ConsignmentShipmentSummary,
  ConsignmentWaybillRow,
} from '@/lib/api/domains/orders/carrier-tracking.client';
import {
  addDays,
  attentionText,
  defaultPeriod,
  groupByShipment,
  handoverCount,
  handoverRecordText,
  handoverStateBadge,
  handoverTargetIds,
  handoverText,
  recordFailure,
  numberText,
  orderNosText,
  periodQuery,
  pickupText,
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
  carrier: 'HANJIN',
  carrierName: '한진택배',
  trackingNo: '100000000001',
  dispatchedAt: '2026-01-05T03:00:00.000Z',
  number: { state: 'current' },
  pickup: 'scanned',
  carrierAnsweredAt: '2026-01-05T04:00:00.000Z',
  ...over,
});

const summary = (
  over: Partial<ConsignmentShipmentSummary> = {}
): ConsignmentShipmentSummary => ({
  shipmentId: 's1',
  orderNos: ['ORD-1'],
  handoverDispatchAttemptId: 'a1',
  attention: null,
  handover: { state: 'not_handed' },
  sameOrderHandovers: [],
  sameOrderHandoversTruncated: false,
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
  it('서버가 준 상자 순서와 판정을 그대로 쓰고, 출고 줄을 상자 밑에 붙인다', () => {
    const groups = groupByShipment({
      shipments: [
        summary({ shipmentId: 's2', handoverDispatchAttemptId: 'a2' }),
        summary({
          shipmentId: 's1',
          handoverDispatchAttemptId: null,
          attention: 'no_current_number',
        }),
      ],
      rows: [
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
      ],
    });

    expect(groups.map((g) => g.summary.shipmentId)).toEqual(['s2', 's1']);
    expect(groups[0].attempts.map((a) => a.dispatchAttemptId)).toEqual([
      'a1',
      'a2',
    ]);
    expect(groups[1].summary.attention).toBe('no_current_number');
  });
});

describe('업체 전달 목록', () => {
  it('서버가 정한 알릴 번호만, 상자 순서대로 탭으로 나눠 담는다', () => {
    const page = {
      shipments: [
        summary({
          shipmentId: 's1',
          handoverDispatchAttemptId: 'a2',
          attention: 'number_changed',
        }),
        summary({
          shipmentId: 's2',
          orderNos: [],
          handoverDispatchAttemptId: 'a3',
        }),
        summary({
          shipmentId: 's3',
          handoverDispatchAttemptId: null,
          attention: 'multiple_current_numbers',
        }),
      ],
      rows: [
        row({
          dispatchAttemptId: 'a1',
          trackingNo: 'OLD',
          number: { state: 'old', reason: 'recalled' },
        }),
        row({ dispatchAttemptId: 'a2', trackingNo: 'NEW', pickup: 'unknown' }),
        row({ dispatchAttemptId: 'a3', shipmentId: 's2', trackingNo: 'T2' }),
        row({ dispatchAttemptId: 'a4', shipmentId: 's3', trackingNo: 'X1' }),
        row({ dispatchAttemptId: 'a5', shipmentId: 's3', trackingNo: 'X2' }),
      ],
    };

    expect(handoverText(page).split('\n')).toEqual([
      '주문번호\t택배사\t송장번호\t택배사 접수',
      'ORD-1\t한진택배\tNEW\t접수 미확인',
      '주문번호 없음\t한진택배\tT2\t택배사 접수 확인',
    ]);
    expect(handoverCount(page)).toBe(2);
    // 기록은 복사한 줄과 같은 출고로 남긴다
    expect(handoverTargetIds(page)).toEqual(['a2', 'a3']);
  });

  it('주문이 여럿이면 쉼표로 잇고, 없으면 없다고 쓴다', () => {
    expect(orderNosText(['A', 'B'])).toBe('A, B');
    expect(orderNosText([])).toBe('주문번호 없음');
  });

  it('서버 판정을 문구로만 바꾸고, 접수 취소는 말하지 않는다', () => {
    expect(attentionText('number_changed')).toContain('정정해 주세요');
    expect(attentionText('number_changed')).not.toContain('취소');
    expect(attentionText('multiple_current_numbers')).toContain('둘 이상');
    expect(attentionText('no_current_number')).toBe(
      '업체에 알릴 현재 번호가 없어요 — 옛 번호를 이미 알렸다면 그 번호는 지금 쓰지 않는 번호예요'
    );
    expect(attentionText('no_current_number')).not.toContain('취소');
    expect(attentionText(null)).toBeNull();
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

describe('접수 문구', () => {
  it('집하 스캔이 없으면 미확인이고, 택배사 답을 아직 못 받았으면 그렇다고 덧붙인다', () => {
    expect(pickupText(row())).toBe('택배사 접수 확인');
    expect(pickupText(row({ pickup: 'unknown' }))).toBe('접수 미확인');
    expect(
      pickupText(row({ pickup: 'unknown', carrierAnsweredAt: null }))
    ).toBe('접수 미확인 · 택배사 답 아직 없음');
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

describe('전달 상태', () => {
  const record = {
    dispatchAttemptId: 'a1',
    trackingNo: '100000000001',
    handedOverAt: '2026-01-05T03:00:00.000Z',
    recordedBy: 'u-1',
    method: 'messenger' as const,
    kind: 'handover' as const,
  };

  it.each([
    [{ state: 'not_handed' as const }, '미전달'],
    [{ state: 'handed' as const, last: record }, '전달함'],
    [{ state: 'correction_needed' as const, lastOld: record }, '정정 필요'],
    [
      { state: 'handed_number_invalid' as const, lastOld: record },
      '알린 번호 무효',
    ],
    [
      {
        state: 'revoked' as const,
        last: { ...record, kind: 'revoke' as const },
      },
      '무효 알림함',
    ],
  ])('%o → %s', (handover, label) => {
    expect(handoverStateBadge(handover)?.label).toBe(label);
  });

  it('알릴 번호가 정해지지 않은 상자는 상태를 붙이지 않는다', () => {
    expect(handoverStateBadge({ state: 'undetermined' })).toBeNull();
  });

  it('기록 한 줄은 누가·언제·어떤 수단으로·어느 번호를 알렸는지 쓴다', () => {
    expect(handoverRecordText(record, '김담당')).toBe(
      '김담당 · 1. 5. 12:00 · 메신저 · 100000000001 알림'
    );
    expect(
      handoverRecordText({ ...record, kind: 'revoke', method: 'phone' }, '')
    ).toBe('이름 모름 · 1. 5. 12:00 · 전화 · 100000000001 무효 알림');
  });
});

describe('기록 실패', () => {
  it('응답을 못 받았거나 서버 오류면 결과를 모른다 — 같은 내용으로 다시 확인한다', () => {
    expect(recordFailure(new Error('Network Error'))).toEqual({
      kind: 'unknown',
    });
    expect(
      recordFailure(new CustomError({ message: 'x', statusCode: 502 }))
    ).toEqual({ kind: 'unknown' });
  });

  it('번호가 그새 바뀌어 거절되면 다시 조회하라고 말한다', () => {
    const failure = recordFailure(
      new CustomError({ message: 'x', statusCode: 409 })
    );
    expect(failure.kind).toBe('rejected');
    expect(failure.kind === 'rejected' && failure.message).toContain(
      '다시 조회'
    );
  });

  it('같은 키를 서버가 아직 처리 중이거나 다른 내용으로 쓰였으면 결과를 모르는 쪽이다', () => {
    const conflict = (code: string) =>
      new CustomError({ message: 'x', statusCode: 409, response: { code } });
    expect(recordFailure(conflict('FULFILLMENT_COMMAND_IN_PROGRESS'))).toEqual({
      kind: 'in_progress',
    });
    expect(recordFailure(conflict('FULFILLMENT_IDEMPOTENCY_MISMATCH'))).toEqual(
      {
        kind: 'mismatch',
      }
    );
    expect(recordFailure(conflict('HANDOVER_NUMBER_STALE')).kind).toBe(
      'rejected'
    );
  });

  it('권한이 없으면 어느 권한인지 말한다', () => {
    const failure = recordFailure(
      new CustomError({ message: 'x', statusCode: 403 })
    );
    expect(failure.kind === 'rejected' && failure.message).toContain(
      '위탁 송장 전달 기록'
    );
  });
});
