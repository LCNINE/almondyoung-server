import type { LedgerAskResult } from '@/lib/api/domains/ai/ledger-ask';
import type { LedgerSpecView } from '@/lib/api/domains/analytics/ledger';
import { askLedger } from './ask-flow';

const SPEC: LedgerSpecView = { shape: 'number', title: '올해 매출' };

/** 차례로 준 답을 돌려주고, 받은 인자를 적어 두는 가짜 ask. */
function fakeAsk(...replies: LedgerAskResult[]) {
  const calls: [question: string, retryOf: string | undefined][] = [];
  const ask = (question: string, retryOf?: string) => {
    calls.push([question, retryOf]);
    const reply = replies[calls.length - 1];
    return reply
      ? Promise.resolve(reply)
      : Promise.reject(new Error('더 부를 답이 없다'));
  };
  return { ask, calls };
}

describe('askLedger', () => {
  it('통과하면 한 번만 묻고, 항목 id 는 기록 id 다', async () => {
    const { ask, calls } = fakeAsk({ id: 'q-1', status: 'ok', spec: SPEC });

    await expect(askLedger(ask, '올해 매출은?')).resolves.toEqual({
      kind: 'ok',
      item: { id: 'q-1', question: '올해 매출은?', spec: SPEC },
    });
    expect(calls).toEqual([['올해 매출은?', undefined]]);
  });

  it('틀리면 그 시도의 id 로 한 번 더 묻는다', async () => {
    const { ask, calls } = fakeAsk(
      { id: 'q-1', status: 'invalid', detail: '모르는 칸' },
      { id: 'q-2', status: 'ok', spec: SPEC }
    );

    await expect(askLedger(ask, '올해 매출은?')).resolves.toEqual({
      kind: 'ok',
      item: { id: 'q-2', question: '올해 매출은?', spec: SPEC },
    });
    expect(calls).toEqual([
      ['올해 매출은?', undefined],
      ['올해 매출은?', 'q-1'],
    ]);
  });

  it('다시 물어도 틀리면 실패이고, 세 번째는 묻지 않는다', async () => {
    const { ask, calls } = fakeAsk(
      { id: 'q-1', status: 'invalid', detail: '모르는 칸' },
      { id: 'q-2', status: 'invalid', detail: '식이 맞지 않음' },
      { id: 'q-3', status: 'ok', spec: SPEC }
    );

    await expect(askLedger(ask, '올해 매출은?')).resolves.toEqual({
      kind: 'failed',
      detail: '식이 맞지 않음',
    });
    expect(calls).toHaveLength(2);
  });

  it('장부로 답할 수 없는 질문이면 한 번만 묻고 그 이유를 준다', async () => {
    const { ask, calls } = fakeAsk({
      id: 'q-1',
      status: 'cannot',
      detail: '장부에 날씨는 없습니다',
    });

    await expect(askLedger(ask, '내일 날씨는?')).resolves.toEqual({
      kind: 'cannot',
      reason: '장부에 날씨는 없습니다',
    });
    expect(calls).toHaveLength(1);
  });

  it('묻다가 던지면 그대로 던진다 — 훅의 오류가 된다', async () => {
    const boom = new Error('서버 오류');
    const ask = (): Promise<LedgerAskResult> => Promise.reject(boom);

    await expect(askLedger(ask, '올해 매출은?')).rejects.toBe(boom);
  });

  it('다시 묻다가 던져도 그대로 던진다', async () => {
    const boom = new Error('서버 오류');
    let n = 0;
    const ask = (): Promise<LedgerAskResult> => {
      n += 1;
      return n === 1
        ? Promise.resolve({ id: 'q-1', status: 'invalid', detail: '모르는 칸' })
        : Promise.reject(boom);
    };

    await expect(askLedger(ask, '올해 매출은?')).rejects.toBe(boom);
  });
});
