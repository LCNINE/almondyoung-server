import type { OrderCollectionStatus } from '@/lib/api/domains/channel/order-collection.client';
import {
  autoCollectText,
  finishedText,
  lastRunText,
  pullBusyText,
  stoppedCollections,
  stoppedText,
} from './collection-view';

const NOW = new Date('2026-12-01T05:40:00Z');
const row = (
  over: Partial<OrderCollectionStatus> = {}
): OrderCollectionStatus => ({
  channel: 'coupang',
  active: true,
  running: false,
  lastRunAt: '2026-12-01T05:36:00Z',
  lastSuccessAt: null,
  status: 'success',
  lastErrorMessage: null,
  quarantined: 0,
  ...over,
});

describe('수집 상태', () => {
  it('15분 넘게 확인하지 못한 활성 채널만 멈춘 것으로 본다', () => {
    const old = { lastRunAt: '2026-12-01T05:10:00Z' };

    expect(
      stoppedCollections(
        [
          row(),
          row({ lastRunAt: '2026-12-01T05:25:00Z' }),
          row({ ...old, active: false }),
          row({ ...old, running: true }),
        ],
        NOW
      )
    ).toEqual([]);
    expect(
      stoppedCollections(
        [row(old), row({ ...old, active: null }), row({ lastRunAt: null })],
        NOW
      )
    ).toHaveLength(3);
    expect(stoppedText(row(old), NOW)).toBe(
      '14:10 이후 주문을 확인하지 못했습니다.'
    );
  });

  it('마지막 확인을 KST 로 보이고 다른 날이면 날짜를 붙인다', () => {
    expect(lastRunText(row(), NOW).text).toBe('마지막 14:36');
    expect(
      lastRunText(row({ lastRunAt: '2026-11-30T05:36:00Z' }), NOW).text
    ).toBe('마지막 11-30 14:36');
  });

  it('실패, 중단, 비활성은 나쁜 상태로 알린다', () => {
    expect(lastRunText(row({ status: 'failed' }), NOW)).toEqual({
      text: '14:36 실패',
      bad: true,
    });
    expect(lastRunText(row({ status: 'interrupted' }), NOW).bad).toBe(true);
    expect(lastRunText(row({ active: false }), NOW)).toEqual({
      text: '비활성 판매처',
      bad: true,
    });
    expect(lastRunText(undefined, NOW).bad).toBe(false);
  });

  it('끝난 결과를 성공과 실패로 가른다', () => {
    expect(finishedText(row()).ok).toBe(true);
    expect(
      finishedText(row({ status: 'failed', lastErrorMessage: '키 확인' }))
    ).toEqual({ ok: false, text: '쿠팡 : 키 확인' });
    expect(finishedText(row({ status: 'interrupted' })).ok).toBe(false);
  });
});

it('지금 켜진 채널만 적는다', () => {
  const rows = (medusa: boolean | null, naver: boolean, coupang: boolean) =>
    [
      { channel: 'medusa', active: medusa },
      { channel: 'naver', active: naver },
      { channel: 'coupang', active: coupang },
    ] as OrderCollectionStatus[];

  expect(autoCollectText(rows(true, false, false))).toBe(
    '자사몰 주문을 5분마다 자동으로 가져옵니다.'
  );
  expect(autoCollectText(rows(true, true, false))).toBe(
    '자사몰, 스마트스토어 주문을 5분마다 자동으로 가져옵니다.'
  );
  expect(autoCollectText(rows(false, false, false))).toContain('없어');
  expect(autoCollectText(rows(null, false, false))).toContain('활성 판매처의');
  expect(autoCollectText(undefined)).toContain('활성 판매처의');
});

describe('이미 가져오는 중 모달 문구', () => {
  const since = '2026-12-02T05:30:00.000Z';

  it('사람이 시작했으면 그 사람 이름으로', () => {
    expect(
      pullBusyText({
        channel: 'coupang',
        runningSince: since,
        startedBy: { kind: 'user', name: '김담당' },
      })
    ).toEqual({
      body: '김담당님이 쿠팡 주문을 가져오고 있어요.',
      details: ['14:30부터'],
    });
  });

  it('크론이면 자동 수집으로', () => {
    expect(
      pullBusyText({
        channel: 'coupang',
        runningSince: since,
        startedBy: { kind: 'cron' },
      }).body
    ).toBe('자동 수집이 쿠팡 주문을 가져오고 있어요.');
  });

  it('시작한 사람 이름이 없으면 식별자 없이 익명 문구를 쓴다', () => {
    expect(
      pullBusyText({
        channel: 'coupang',
        runningSince: since,
        startedBy: { kind: 'user' },
      }).body
    ).toBe('이름을 확인할 수 없는 담당자가 쿠팡 주문을 가져오고 있어요.');
  });

  it('누가 언제인지 모르면 그 줄을 빼고 말한다', () => {
    expect(
      pullBusyText({ channel: 'coupang', runningSince: null, startedBy: null })
    ).toEqual({ body: '쿠팡 주문을 이미 가져오고 있어요.', details: [] });
  });
});
