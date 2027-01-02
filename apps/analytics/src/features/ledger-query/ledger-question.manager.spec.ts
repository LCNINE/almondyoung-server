import { BadRequestError, ServiceUnavailableError, TooManyRequestsError } from '@app/shared';
import { parseLedgerSpec } from './domain/ledger-spec';
import { LEDGER_SPEC_CHAR_LIMIT, LedgerQuestionManager } from './ledger-question.manager';
import type { LedgerQueryRunner } from './read-model/ledger-query.runner';
import type { LedgerQuestionRepository, LedgerQuestionRow } from './read-model/ledger-question.repository';

const goodSpec = { entity: 'customer', values: [{ name: 'total', expr: 'sum(amount)' }], shape: 'number' };

function makeManager(check: () => Promise<void> = () => Promise.resolve()) {
  const rows: LedgerQuestionRow[] = [];
  const insert = jest.fn((row: LedgerQuestionRow) => {
    rows.push(row);
    return Promise.resolve(`id-${rows.length}`);
  });
  const runnerCheck = jest.fn(check);
  const manager = new LedgerQuestionManager(
    { check: runnerCheck } as unknown as LedgerQueryRunner,
    { insert } as unknown as LedgerQuestionRepository,
  );
  return { manager, rows, insert, runnerCheck };
}

const base = { userId: 'user-1', question: '100만원 이상 쓴 고객 수' };

describe('LedgerQuestionManager.record', () => {
  it('못 담는 이유가 오면 돌리지 않고 cannot 으로 적는다', async () => {
    const { manager, rows, runnerCheck } = makeManager();
    const outcome = await manager.record({ ...base, cannot: '재고 정보는 장부에 없습니다', model: 'm-1' });
    expect(outcome).toEqual({ id: 'id-1', status: 'cannot', detail: '재고 정보는 장부에 없습니다' });
    expect(runnerCheck).not.toHaveBeenCalled();
    expect(rows).toEqual([
      { userId: 'user-1', question: base.question, status: 'cannot', spec: null, detail: '재고 정보는 장부에 없습니다', model: 'm-1', retryOf: null },
    ]);
  });

  it('명세가 시험 실행을 통과하면 ok 로 적는다 — 명세와 앞 시도 id 도 함께', async () => {
    const { manager, rows, runnerCheck } = makeManager();
    const retryOf = '7d3f2c1e-0000-4000-8000-000000000001';
    const outcome = await manager.record({ ...base, spec: goodSpec, retryOf });
    expect(outcome).toEqual({ id: 'id-1', status: 'ok' });
    expect(runnerCheck).toHaveBeenCalledWith(expect.objectContaining({ entity: 'customer' }));
    expect(rows).toEqual([{ userId: 'user-1', question: base.question, status: 'ok', spec: goodSpec, detail: null, model: null, retryOf }]);
  });

  it('시험 실행이 400 이면 invalid 로 적고 그 이유를 돌려준다', async () => {
    const { manager, rows } = makeManager(() => Promise.reject(new BadRequestError('식을 계산하지 못했습니다: column "nope" does not exist')));
    const outcome = await manager.record({ ...base, spec: goodSpec });
    expect(outcome).toEqual({ id: 'id-1', status: 'invalid', detail: '식을 계산하지 못했습니다: column "nope" does not exist' });
    expect(rows[0]).toEqual(expect.objectContaining({ status: 'invalid', spec: goodSpec, detail: outcome.detail }));
  });

  it('명세 검사(parseLedgerSpec)가 던진 400 도 invalid 이고 실행기에 가지 않는다', async () => {
    const { manager, rows, runnerCheck } = makeManager();
    const bad = { ...goodSpec, values: [{ name: 'total', expr: '(select 1)' }] };
    let message = '';
    try {
      parseLedgerSpec(bad);
    } catch (error) {
      if (error instanceof BadRequestError) message = error.message;
    }
    expect(message).not.toBe('');
    const outcome = await manager.record({ ...base, spec: bad });
    expect(outcome).toEqual({ id: 'id-1', status: 'invalid', detail: message });
    expect(rows[0]).toEqual(expect.objectContaining({ status: 'invalid', spec: bad, detail: outcome.detail }));
    expect(runnerCheck).not.toHaveBeenCalled();
  });

  it('명세도 이유도 없으면 invalid 로 적는다', async () => {
    const { manager, rows, runnerCheck } = makeManager();
    const outcome = await manager.record({ ...base });
    expect(outcome).toEqual({ id: 'id-1', status: 'invalid', detail: '답을 명세로 읽지 못했습니다' });
    expect(rows[0]).toEqual(expect.objectContaining({ status: 'invalid', spec: null, detail: '답을 명세로 읽지 못했습니다' }));
    expect(runnerCheck).not.toHaveBeenCalled();
  });

  it('명세 JSON 이 상한을 넘으면 검사·시험 실행 없이 명세 없는 invalid 로 적는다', async () => {
    const { manager, rows, runnerCheck } = makeManager();
    const long = { ...goodSpec, note: 'x'.repeat(LEDGER_SPEC_CHAR_LIMIT) };
    const outcome = await manager.record({ ...base, spec: long });
    expect(outcome).toEqual({ id: 'id-1', status: 'invalid', detail: '명세가 너무 깁니다' });
    expect(rows[0]).toEqual(expect.objectContaining({ status: 'invalid', spec: null, detail: '명세가 너무 깁니다' }));
    expect(runnerCheck).not.toHaveBeenCalled();
    expect(LEDGER_SPEC_CHAR_LIMIT).toBe(20_000);
  });

  it('명세 JSON 이 상한과 같으면 길이로 거르지 않고 평소처럼 검사한다', async () => {
    const { manager, rows } = makeManager();
    const pad = LEDGER_SPEC_CHAR_LIMIT - JSON.stringify({ ...goodSpec, note: '' }).length;
    const exact = { ...goodSpec, note: 'x'.repeat(pad) };
    expect(JSON.stringify(exact)).toHaveLength(LEDGER_SPEC_CHAR_LIMIT);
    // 모르는 칸(note)이라 검사기가 거절한다 — 길이 문구가 아니라 검사기 문구이고 명세도 함께 적힌다.
    const outcome = await manager.record({ ...base, spec: exact });
    expect(outcome.status).toBe('invalid');
    expect(outcome.detail).not.toBe('명세가 너무 깁니다');
    expect(rows[0].spec).toBe(exact);
  });

  it('명세와 이유가 함께 오면 400 이고 아무것도 적지 않는다', async () => {
    const { manager, insert, runnerCheck } = makeManager();
    await expect(manager.record({ ...base, spec: goodSpec, cannot: '못 합니다' })).rejects.toThrow(BadRequestError);
    expect(insert).not.toHaveBeenCalled();
    expect(runnerCheck).not.toHaveBeenCalled();
  });

  it('시험 실행이 바쁨(429)·꺼짐(503)·고장이면 적지 않고 그대로 던진다', async () => {
    for (const error of [new TooManyRequestsError('바쁨'), new ServiceUnavailableError('꺼짐'), new Error('고장')]) {
      const { manager, insert } = makeManager(() => Promise.reject(error));
      await expect(manager.record({ ...base, spec: goodSpec })).rejects.toBe(error);
      expect(insert).not.toHaveBeenCalled();
    }
  });

  it('이유가 500자를 넘으면 잘라서 적고 돌려준다', async () => {
    const { manager, rows } = makeManager(() => Promise.reject(new BadRequestError(`식을 계산하지 못했습니다: ${'가'.repeat(600)}`)));
    const outcome = await manager.record({ ...base, spec: goodSpec });
    expect(outcome.detail).toHaveLength(500);
    expect(rows[0].detail).toBe(outcome.detail);
  });

  it('인증된 요청인데 사용자가 없으면 400 이 아니라 서버 오류다', async () => {
    const { manager, insert } = makeManager();
    const failure = await manager.record({ question: base.question, spec: goodSpec }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(BadRequestError);
    expect(insert).not.toHaveBeenCalled();
  });
});
