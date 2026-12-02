import { Logger } from '@nestjs/common';
import { OrderCollectionStatusReader } from './order-collection-status.reader';
import { syncErrorLabel } from './sync-error-label';

const updatedAt = new Date('2026-12-01T03:00:00.000Z');
const watermark = new Date('2026-11-30T00:00:00.000Z');

type Row = { status: string; lastErrorMessage: string | null };

function makeReader(options: { rows: Record<string, Row>; running?: string[][]; sites?: string[] | Error }) {
  const running = [...(options.running ?? [])];
  const db = {
    db: {
      execute: () => Promise.resolve((running.shift() ?? []).map((channel) => ({ channel }))),
    },
  };
  const syncStatus = {
    getSyncStatus: (channel: string) =>
      Promise.resolve(options.rows[channel] ? { ...options.rows[channel], updatedAt, lastSyncAt: watermark } : null),
  };
  const failures = { summarizeQuarantined: () => Promise.resolve({ quarantined: 2, oldestCreatedAt: null }) };
  const sites = options.sites ?? ['medusa', 'naver'];
  const salesChannels = {
    getActiveSites: () => (sites instanceof Error ? Promise.reject(sites) : Promise.resolve(sites)),
  };

  return new OrderCollectionStatusReader(db as never, syncStatus as never, failures as never, salesChannels as never);
}

describe('OrderCollectionStatusReader', () => {
  afterEach(() => jest.restoreAllMocks());

  it('확인 시각은 워터마크가 아니라 행을 갱신한 시각이고, 기록이 없으면 never 다', async () => {
    const result = await makeReader({ rows: { medusa: { status: 'success', lastErrorMessage: null } } }).list();

    expect(result).toEqual([
      {
        channel: 'medusa',
        active: true,
        running: false,
        lastRunAt: updatedAt.toISOString(),
        lastSuccessAt: updatedAt.toISOString(),
        status: 'success',
        lastErrorMessage: null,
        quarantined: 2,
      },
      expect.objectContaining({ channel: 'naver', active: true, lastRunAt: null, status: 'never' }),
      expect.objectContaining({ channel: 'coupang', active: false, lastRunAt: null, status: 'never' }),
    ]);
  });

  it('도는 중 표시가 남았는데 잡고 있는 곳이 없으면 중단이다', async () => {
    const rows = {
      medusa: { status: 'in_progress', lastErrorMessage: null },
      naver: { status: 'in_progress', lastErrorMessage: null },
    };
    const result = await makeReader({ rows, running: [[], ['naver']] }).list();

    expect(result[0]).toMatchObject({ running: false, status: 'interrupted', lastSuccessAt: null });
    expect(result[1]).toMatchObject({ running: true, status: 'in_progress', lastSuccessAt: null });
  });

  it('활성 조회가 실패해도 나머지는 보여 준다', async () => {
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
    const result = await makeReader({ rows: {}, sites: new Error('core down') }).list();

    expect(result.map((row) => row.active)).toEqual([null, null, null]);
  });

  it('오류 원문을 내보내지 않는다', async () => {
    const raw = '쿠팡 400: {"receiver":"홍길동","phone":"010-1234-5678"} Bearer secret-token';
    const result = await makeReader({ rows: { coupang: { status: 'failed', lastErrorMessage: raw } } }).list();

    expect(result[2].status).toBe('failed');
    expect(JSON.stringify(result)).not.toMatch(/홍길동|010-1234|secret-token/);
    expect(result[2].lastErrorMessage).toBe(syncErrorLabel('알 수 없는 오류'));
  });
});

describe('syncErrorLabel', () => {
  it.each([
    ['Request failed with status code 401', '인증'],
    ['쿠팡 403: 접근 거부', '인증'],
    ['Request failed with status code 429', '제한'],
    ['쿠팡 503: 점검', '서버'],
    ['쿠팡 시간 초과(10000ms): GET /x', '연결'],
    ['connect ECONNREFUSED 127.0.0.1:9000', '연결'],
  ])('%s', (message, expected) => {
    expect(syncErrorLabel(message)).toContain(expected);
  });

  it('오류가 없으면 null', () => {
    expect(syncErrorLabel(null)).toBeNull();
  });
});
