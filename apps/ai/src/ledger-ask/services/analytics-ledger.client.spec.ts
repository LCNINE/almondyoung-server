import { UpstreamUnavailableError } from '@app/shared';
import { HttpException } from '@nestjs/common';
import type { LedgerGrammar } from '../lib/ledger-grammar';
import { ANALYTICS_READ_TIMEOUT_MS, ANALYTICS_RECORD_TIMEOUT_MS, AnalyticsLedgerClient } from './analytics-ledger.client';

const GRAMMAR: LedgerGrammar = {
  columns: [{ name: 'amount', type: 'numeric', meaning: '줄 금액' }],
  keywords: ['and'],
  functions: ['sum'],
  limits: { exprChars: 400, rows: 300, timeoutSeconds: 10 },
  examples: [],
};
const AUTH = { Cookie: 'session=caller', Authorization: 'Bearer caller-token' };
const ID = '7b1c2d3e-0000-4000-8000-000000000001';

/** analytics 전역 예외 필터가 내는 오류 본문 모양(libs/shared/src/filters/http-exception.filter.ts). */
function errorBody(status: number, message: string): Response {
  return Response.json({ success: false, error: 'X', code: 'X', message }, { status });
}

let fetchSpy: jest.SpyInstance<Promise<Response>, Parameters<typeof fetch>>;

beforeEach(() => {
  delete process.env.ANALYTICS_SERVICE_URL;
  fetchSpy = jest.spyOn(globalThis, 'fetch');
});

afterEach(() => {
  jest.restoreAllMocks();
});

function lastCall(): { url: string; init: RequestInit | undefined } {
  const [url, init] = fetchSpy.mock.calls[fetchSpy.mock.calls.length - 1];
  const href = typeof url === 'string' ? url : url instanceof URL ? url.href : url.url;
  return { url: href, init };
}

describe('AnalyticsLedgerClient', () => {
  it('grammar 는 부른 사람의 헤더로 /ledger/grammar 를 읽는다(접두사·감싸기 없음)', async () => {
    process.env.ANALYTICS_SERVICE_URL = 'http://analytics.internal:3040/';
    fetchSpy.mockResolvedValueOnce(Response.json(GRAMMAR));

    await expect(new AnalyticsLedgerClient().grammar(AUTH)).resolves.toEqual(GRAMMAR);

    const { url, init } = lastCall();
    expect(url).toBe('http://analytics.internal:3040/ledger/grammar');
    expect(init?.headers).toEqual(AUTH);
  });

  it('grammar 는 기억하지 않는다 — 두 번 부르면 두 번 읽는다(모델 호출 전 analytics 의 권한·테넌트 확인)', async () => {
    const client = new AnalyticsLedgerClient();
    fetchSpy.mockResolvedValueOnce(Response.json(GRAMMAR));
    fetchSpy.mockResolvedValueOnce(errorBody(403, '권한이 없습니다'));

    await expect(client.grammar(AUTH)).resolves.toEqual(GRAMMAR);
    await expect(client.grammar(AUTH)).rejects.toMatchObject({ status: 403, message: '권한이 없습니다' });
    expect(fetchSpy).toHaveBeenCalledTimes(2);
  });

  it('부를 때마다 시간 제한 신호를 싣는다 — 읽기 10초, 기록 20초', async () => {
    const timeout = jest.spyOn(AbortSignal, 'timeout');
    fetchSpy.mockImplementation(() => Promise.resolve(Response.json(GRAMMAR)));
    const client = new AnalyticsLedgerClient();

    await client.grammar(AUTH);
    expect(lastCall().init?.signal).toBeInstanceOf(AbortSignal);
    await client.detail(AUTH, ID);
    await client.record(AUTH, { question: '올해 매출 합계' });
    expect(timeout.mock.calls).toEqual([[ANALYTICS_READ_TIMEOUT_MS], [ANALYTICS_READ_TIMEOUT_MS], [ANALYTICS_RECORD_TIMEOUT_MS]]);
    expect([ANALYTICS_READ_TIMEOUT_MS, ANALYTICS_RECORD_TIMEOUT_MS]).toEqual([10_000, 20_000]);
  });

  it('시간 제한에 걸리면 닿지 못한 것과 같은 502 다', async () => {
    jest.spyOn(AbortSignal, 'timeout').mockImplementation(() => AbortSignal.abort(new DOMException('timed out', 'TimeoutError')));
    // 실제 fetch 처럼 신호가 이미 끊겼으면 그 이유로 거절한다.
    fetchSpy.mockImplementation((_url, init) =>
      init?.signal?.aborted ? Promise.reject(init.signal.reason) : Promise.resolve(Response.json(GRAMMAR)),
    );
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(new AnalyticsLedgerClient().record(AUTH, { question: '올해 매출 합계' })).rejects.toBeInstanceOf(
      UpstreamUnavailableError,
    );
  });

  it('record 는 본문을 JSON 으로 POST /ledger/queries 에 보내고 201 의 본문을 돌려준다', async () => {
    fetchSpy.mockResolvedValueOnce(Response.json({ id: 'q-1', status: 'ok' }, { status: 201 }));
    const body = { question: '올해 매출 합계', spec: { entity: 'customer' }, model: 'claude-opus-5-5' };

    await expect(new AnalyticsLedgerClient().record(AUTH, body)).resolves.toEqual({ id: 'q-1', status: 'ok' });

    const { url, init } = lastCall();
    expect(url).toBe('http://localhost:3040/ledger/queries');
    expect(init?.method).toBe('POST');
    expect(init?.headers).toEqual({ ...AUTH, 'Content-Type': 'application/json' });
    expect(typeof init?.body === 'string' ? JSON.parse(init.body) : undefined).toEqual(body);
  });

  it('analytics 가 준 4xx·5xx 는 상태와 message 를 그대로 넘긴다', async () => {
    fetchSpy.mockResolvedValueOnce(errorBody(429, '장부 조회가 몰려 있습니다'));

    const attempt = new AnalyticsLedgerClient().record(AUTH, { question: '올해 매출 합계' });

    await expect(attempt).rejects.toBeInstanceOf(HttpException);
    await expect(attempt).rejects.toMatchObject({ status: 429, message: '장부 조회가 몰려 있습니다' });
  });

  it('오류 본문이 JSON 이 아니면 상태만 넘기고 문구는 일반 문구다', async () => {
    fetchSpy.mockResolvedValueOnce(new Response('<html>bad gateway</html>', { status: 503 }));

    await expect(new AnalyticsLedgerClient().record(AUTH, { question: '올해 매출 합계' })).rejects.toMatchObject({
      status: 503,
      message: '고객 장부 서비스가 답하지 않았습니다. (503)',
    });
  });

  it('analytics 에 닿지 못하면 502 다', async () => {
    fetchSpy.mockRejectedValueOnce(new TypeError('fetch failed'));
    jest.spyOn(console, 'error').mockImplementation(() => undefined);

    await expect(new AnalyticsLedgerClient().record(AUTH, { question: '올해 매출 합계' })).rejects.toBeInstanceOf(
      UpstreamUnavailableError,
    );
  });

  it('detail 은 GET /ledger/queries/:id 를 읽고 404 는 404 로 넘긴다', async () => {
    const client = new AnalyticsLedgerClient();
    const row = {
      id: ID,
      question: '올해 매출 합계',
      status: 'invalid',
      spec: null,
      detail: '답을 명세로 읽지 못했습니다',
    };
    fetchSpy.mockResolvedValueOnce(Response.json(row));

    await expect(client.detail(AUTH, ID)).resolves.toEqual(row);
    expect(lastCall().url).toBe(`http://localhost:3040/ledger/queries/${ID}`);

    fetchSpy.mockResolvedValueOnce(errorBody(404, '질문 기록을 찾을 수 없습니다'));
    await expect(client.detail(AUTH, ID)).rejects.toMatchObject({
      status: 404,
      message: '질문 기록을 찾을 수 없습니다',
    });
  });
});
