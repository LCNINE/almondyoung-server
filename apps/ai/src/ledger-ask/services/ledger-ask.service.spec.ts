import Anthropic from '@anthropic-ai/sdk';
import { BadRequestError, NotFoundError, TooManyRequestsError, UpstreamUnavailableError } from '@app/shared';
import { HttpException } from '@nestjs/common';
import type { LedgerGrammar } from '../lib/ledger-grammar';
import type {
  AnalyticsLedger,
  LedgerQuestionDetail,
  LedgerQuestionOutcome,
  LedgerRecordBody,
} from './analytics-ledger.client';
import { analyticsStatusError } from './ledger-ask.errors';
import { LedgerAskService } from './ledger-ask.service';
import type { LedgerModel, LedgerModelParams, LedgerModelReply } from './ledger-model';

const GRAMMAR: LedgerGrammar = {
  columns: [{ name: 'amount', type: 'numeric', meaning: '줄 금액' }],
  keywords: ['and', 'filter'],
  functions: ['sum'],
  limits: { exprChars: 400, rows: 300, timeoutSeconds: 10 },
  examples: [{ question: '올해 매출', spec: { entity: 'customer', shape: 'number' } }],
};

const SPEC = { entity: 'customer', shape: 'number', values: [{ name: 'total', expr: 'sum(amount)', label: '합' }] };
const AUTH = { Authorization: 'Bearer caller-token' };
const RETRY_ID = '7b1c2d3e-0000-4000-8000-000000000001';

function reply(text: string, overrides: Partial<LedgerModelReply> = {}): LedgerModelReply {
  return {
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text, citations: null }],
    usage: { input_tokens: 9000, output_tokens: 300, cache_read_input_tokens: 0, cache_creation_input_tokens: 8800 },
    ...overrides,
  };
}

function setup(
  options: { reply?: LedgerModelReply; outcome?: LedgerQuestionOutcome; earlier?: LedgerQuestionDetail } = {},
) {
  const create = jest.fn<Promise<LedgerModelReply>, Parameters<LedgerModel['create']>>(() =>
    Promise.resolve(options.reply ?? reply(JSON.stringify(SPEC))),
  );
  const record = jest.fn<Promise<LedgerQuestionOutcome>, [Record<string, string>, LedgerRecordBody]>(() =>
    Promise.resolve(options.outcome ?? { id: 'q-1', status: 'ok' }),
  );
  const detail = jest.fn<Promise<LedgerQuestionDetail>, [Record<string, string>, string]>(() =>
    options.earlier
      ? Promise.resolve(options.earlier)
      : Promise.reject(new NotFoundError('질문 기록을 찾을 수 없습니다')),
  );
  const grammar = jest.fn<Promise<LedgerGrammar>, [Record<string, string>]>(() => Promise.resolve(GRAMMAR));
  const analytics: AnalyticsLedger = { grammar, record, detail };
  const model: LedgerModel = { create };
  const service = new LedgerAskService(analytics, model);
  return { service, create, record, detail, grammar };
}

function sentParams(
  create: jest.Mock<Promise<LedgerModelReply>, Parameters<LedgerModel['create']>>,
  call = 0,
): LedgerModelParams {
  return create.mock.calls[call][0];
}

function userTurn(params: LedgerModelParams): string {
  const content = params.messages[0].content;
  if (typeof content !== 'string') throw new Error('사용자 턴은 글이어야 한다');
  return content;
}

const CTX = { authHeaders: AUTH };

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  delete process.env.LEDGER_AI_MODEL;
});

describe('LedgerAskService.ask', () => {
  it('명세를 낸 답은 record 에 명세와 함께 보내고, 통과하면 그 명세를 돌려준다', async () => {
    const { service, record } = setup();

    const result = await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(record).toHaveBeenCalledWith(AUTH, { question: '올해 매출 합계', spec: SPEC, model: 'claude-opus-5-5' });
    expect(result).toEqual({ id: 'q-1', status: 'ok', spec: SPEC });
  });

  it('검사에 걸린 명세는 invalid 와 검사기 문구를 돌려준다', async () => {
    const { service } = setup({ outcome: { id: 'q-2', status: 'invalid', detail: '모르는 칸: foo' } });

    await expect(service.ask({ question: '올해 매출 합계' }, CTX)).resolves.toEqual({
      id: 'q-2',
      status: 'invalid',
      detail: '모르는 칸: foo',
    });
  });

  it('{"cannot": …} 답은 record 에 cannot 으로 보내고 결과도 cannot 이다', async () => {
    const reason = '상품이 대상인 질문은 이 장부로 답할 수 없습니다.';
    const { service, record } = setup({
      reply: reply(JSON.stringify({ cannot: reason })),
      outcome: { id: 'q-3', status: 'cannot', detail: reason },
    });

    const result = await service.ask({ question: '잘 팔리는 상품' }, CTX);

    expect(record).toHaveBeenCalledWith(AUTH, { question: '잘 팔리는 상품', cannot: reason, model: 'claude-opus-5-5' });
    expect(result).toEqual({ id: 'q-3', status: 'cannot', detail: reason });
  });

  it('cannot 이유는 analytics 의 한도(400자)로 자른다', async () => {
    const { service, record } = setup({
      reply: reply(JSON.stringify({ cannot: '가'.repeat(450) })),
      outcome: { id: 'q-3', status: 'cannot', detail: '가'.repeat(400) },
    });

    await service.ask({ question: '잘 팔리는 상품' }, CTX);

    expect(record.mock.calls[0][1].cannot).toHaveLength(400);
  });

  it('못 읽는 답은 record 에 명세도 이유도 없이 보내고 결과는 invalid 다', async () => {
    const { service, record } = setup({
      reply: reply('죄송합니다, 다시 생각해 보겠습니다'),
      outcome: { id: 'q-4', status: 'invalid', detail: '답을 명세로 읽지 못했습니다' },
    });

    const result = await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(record).toHaveBeenCalledWith(AUTH, { question: '올해 매출 합계', model: 'claude-opus-5-5' });
    expect(result).toEqual({ id: 'q-4', status: 'invalid', detail: '답을 명세로 읽지 못했습니다' });
  });

  it('max_tokens 로 끊긴 답도 평소처럼 읽는다 — 대개 못 읽어 틀린 시도로 적힌다', async () => {
    const { service, record } = setup({
      reply: reply('{"entity": "customer", "sha', { stop_reason: 'max_tokens' }),
      outcome: { id: 'q-5', status: 'invalid', detail: '답을 명세로 읽지 못했습니다' },
    });

    await expect(service.ask({ question: '올해 매출 합계' }, CTX)).resolves.toMatchObject({ status: 'invalid' });
    expect(record).toHaveBeenCalledWith(AUTH, { question: '올해 매출 합계', model: 'claude-opus-5-5' });
  });

  it('text 블록만 이어 읽는다', async () => {
    const { service, record } = setup({
      reply: reply('', {
        content: [
          { type: 'thinking', thinking: '생각', signature: 'sig' },
          { type: 'text', text: '{"entity": "customer", ', citations: null },
          { type: 'text', text: '"shape": "number"}', citations: null },
        ],
      }),
    });

    await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(record.mock.calls[0][1].spec).toEqual({ entity: 'customer', shape: 'number' });
  });

  it('record 에 보내는 model 은 요청한 모델이 아니라 응답의 모델이다(대체 모델로 답했을 수 있다)', async () => {
    const { service, record } = setup({ reply: reply(JSON.stringify(SPEC), { model: 'claude-sonnet-5-5' }) });

    await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(record.mock.calls[0][1].model).toBe('claude-sonnet-5-5');
  });

  it('retryOf 가 있으면 앞 시도의 명세와 오류 문구가 사용자 턴에 들어가고 record 에 retryOf 를 싣는다', async () => {
    const earlier: LedgerQuestionDetail = {
      id: RETRY_ID,
      question: '예전에 물은 다른 질문',
      status: 'invalid',
      spec: { entity: 'customer', shape: 'nope' },
      detail: 'shape 는 number·bars·trend·grid 중 하나다',
    };
    const { service, create, record, detail } = setup({ earlier });

    await service.ask({ question: '올해 매출 합계', retryOf: RETRY_ID }, CTX);

    expect(detail).toHaveBeenCalledWith(AUTH, RETRY_ID);
    const turn = userTurn(sentParams(create));
    expect(turn).toContain('"shape": "nope"');
    expect(turn).toContain('거절 이유: shape 는 number·bars·trend·grid 중 하나다');
    // 앞 시도의 질문은 믿지 않는다 — 이번 요청의 질문을 쓴다.
    expect(turn).toContain('질문: 올해 매출 합계');
    expect(turn).not.toContain('예전에 물은 다른 질문');
    expect(record.mock.calls[0][1]).toMatchObject({ question: '올해 매출 합계', retryOf: RETRY_ID });
  });

  it('retryOf 의 앞 시도가 못 읽은 답(명세 null)이면 읽지 못했다는 안내가 들어간다', async () => {
    const { service, create } = setup({
      earlier: { id: RETRY_ID, question: '올해 매출 합계', status: 'invalid', spec: null, detail: null },
    });

    await service.ask({ question: '올해 매출 합계', retryOf: RETRY_ID }, CTX);

    expect(userTurn(sentParams(create))).toContain('앞 답을 JSON 으로 읽지 못했다');
  });

  it('retryOf 의 앞 시도가 틀린 시도가 아니면 400 이고 Claude 를 부르지 않는다', async () => {
    const { service, create, record } = setup({
      earlier: { id: RETRY_ID, question: '올해 매출 합계', status: 'ok', spec: SPEC, detail: null },
    });

    const attempt = service.ask({ question: '올해 매출 합계', retryOf: RETRY_ID }, CTX);

    await expect(attempt).rejects.toBeInstanceOf(BadRequestError);
    await expect(attempt).rejects.toThrow('다시 물을 수 있는 것은 틀린 시도뿐입니다');
    expect(create).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('retryOf 가 남의 것·없는 것이면 404 가 그대로 나가고 Claude 를 부르지 않는다', async () => {
    const { service, create } = setup();

    await expect(service.ask({ question: '올해 매출 합계', retryOf: RETRY_ID }, CTX)).rejects.toBeInstanceOf(
      NotFoundError,
    );
    expect(create).not.toHaveBeenCalled();
  });

  it('문법은 요청마다 Claude 보다 먼저 읽는다 — 처음 묻기·다시 묻기 모두', async () => {
    const earlier: LedgerQuestionDetail = { id: RETRY_ID, question: 'q', status: 'invalid', spec: null, detail: null };
    const { service, create, grammar } = setup({ earlier });

    await service.ask({ question: '올해 매출 합계' }, CTX);
    await service.ask({ question: '올해 매출 합계', retryOf: RETRY_ID }, CTX);

    expect(grammar).toHaveBeenCalledTimes(2);
    expect(create).toHaveBeenCalledTimes(2);
    for (const index of [0, 1]) {
      expect(grammar.mock.invocationCallOrder[index]).toBeLessThan(create.mock.invocationCallOrder[index]);
    }
  });

  it('analytics 가 문법을 거절하면(403 등) 그 상태로 나가고 Claude 를 부르지 않는다', async () => {
    const { service, create, record, grammar } = setup();
    grammar.mockRejectedValueOnce(analyticsStatusError(403, '권한이 없습니다'));

    await expect(service.ask({ question: '올해 매출 합계' }, CTX)).rejects.toMatchObject({ status: 403 });
    expect(create).not.toHaveBeenCalled();
    expect(record).not.toHaveBeenCalled();
  });

  it('시스템 지시문은 두 요청에서 글자까지 같고 캐시 표시가 붙는다', async () => {
    const { service, create } = setup();

    await service.ask({ question: '올해 매출 합계' }, CTX);
    await service.ask({ question: '석 달 안 산 고객', retryOf: undefined }, CTX);

    const first = sentParams(create, 0).system;
    const second = sentParams(create, 1).system;
    expect(Array.isArray(first) && first.length).toBe(1);
    expect(Array.isArray(first) && first[0]).toMatchObject({ type: 'text', cache_control: { type: 'ephemeral' } });
    expect(JSON.stringify(second)).toBe(JSON.stringify(first));
    // 질문·날짜는 사용자 턴에만 있다.
    expect(JSON.stringify(first)).not.toContain('올해 매출 합계');
  });

  it('요청은 정한 값 그대로다 — thinking·temperature 는 보내지 않는다', async () => {
    const { service, create } = setup();
    const signal = new AbortController().signal;

    await service.ask({ question: '올해 매출 합계' }, { authHeaders: AUTH, signal });

    const [params, options] = create.mock.calls[0];
    expect(params).toMatchObject({
      model: 'claude-opus-5-5',
      max_tokens: 8000,
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      output_config: { effort: 'medium' },
    });
    expect(params).not.toHaveProperty('thinking');
    expect(params).not.toHaveProperty('temperature');
    expect(params.messages).toHaveLength(1);
    expect(userTurn(params)).toMatch(/^질문: 올해 매출 합계\n오늘: \d{4}-\d{2}-\d{2}$/);
    expect(options).toEqual({ signal, timeout: 40_000, maxRetries: 0 });
  });

  it('LEDGER_AI_MODEL 이 있으면 그 모델을 부른다', async () => {
    process.env.LEDGER_AI_MODEL = 'claude-sonnet-5-5';
    const { service, create } = setup();

    await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(sentParams(create).model).toBe('claude-sonnet-5-5');
  });

  it("stop_reason 'refusal' 이면 422 이고 record 를 부르지 않는다", async () => {
    const { service, record } = setup({ reply: reply('', { stop_reason: 'refusal', content: [] }) });

    const attempt = service.ask({ question: '올해 매출 합계' }, CTX);

    await expect(attempt).rejects.toBeInstanceOf(HttpException);
    await expect(attempt).rejects.toMatchObject({ status: 422, message: 'AI 가 이 질문을 처리하지 않았습니다' });
    expect(record).not.toHaveBeenCalled();
  });

  it('record 가 429 를 주면 그 상태와 문구가 그대로 나간다', async () => {
    const { service, record } = setup();
    record.mockRejectedValueOnce(analyticsStatusError(429, '장부 조회가 몰려 있습니다'));

    const attempt = service.ask({ question: '올해 매출 합계' }, CTX);

    await expect(attempt).rejects.toMatchObject({ status: 429, message: '장부 조회가 몰려 있습니다' });
  });

  it('Anthropic 429 는 429, 그 밖의 API 오류는 502 다', async () => {
    const busy = setup();
    busy.create.mockRejectedValueOnce(new Anthropic.RateLimitError(429, undefined, 'rate limited', new Headers()));
    await expect(busy.service.ask({ question: '올해 매출 합계' }, CTX)).rejects.toBeInstanceOf(TooManyRequestsError);
    expect(busy.record).not.toHaveBeenCalled();

    const broken = setup();
    broken.create.mockRejectedValueOnce(new Anthropic.InternalServerError(500, undefined, 'boom', new Headers()));
    await expect(broken.service.ask({ question: '올해 매출 합계' }, CTX)).rejects.toBeInstanceOf(
      UpstreamUnavailableError,
    );
    expect(broken.record).not.toHaveBeenCalled();
  });

  it('Anthropic 밖의 예외(키 없음 503 등)는 그대로 던진다', async () => {
    const { service, create } = setup();
    const missingKey = new Error('ANTHROPIC_API_KEY 가 설정되지 않았습니다.');
    create.mockRejectedValueOnce(missingKey);

    await expect(service.ask({ question: '올해 매출 합계' }, CTX)).rejects.toBe(missingKey);
  });

  it('사용량을 한 줄 남긴다 — 응답의 모델과 캐시 토큰 포함', async () => {
    const { service } = setup({
      reply: reply(JSON.stringify(SPEC), {
        model: 'claude-opus-5-5',
        usage: { input_tokens: 120, output_tokens: 300, cache_read_input_tokens: 8800, cache_creation_input_tokens: 0 },
      }),
    });

    await service.ask({ question: '올해 매출 합계' }, CTX);

    expect(console.info).toHaveBeenCalledWith('[ai/ledger-ask] usage', {
      stage: 'ask',
      model: 'claude-opus-5-5',
      inputTokens: 120,
      outputTokens: 300,
      cacheReadTokens: 8800,
      cacheCreationTokens: 0,
    });
  });
});
