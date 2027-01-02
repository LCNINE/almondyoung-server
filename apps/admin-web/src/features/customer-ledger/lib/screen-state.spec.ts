import { CustomError } from '@/lib/api/customError';
import type { LedgerSpecView } from '@/lib/api/domains/analytics/ledger';
import type { LedgerRun } from '@/lib/services/analytics/ledger';
import {
  askNotice,
  canAsk,
  computeError,
  screenMessage,
  shownRun,
} from './screen-state';

const error = (statusCode: number, message = '서버 문구') =>
  new CustomError({ message, statusCode });

describe('screenMessage', () => {
  it('400 은 서버 문구 그대로다 — 식이 틀렸는지 무거운지는 서버가 안다', () => {
    expect(
      screenMessage(error(400, '질문이 너무 무겁습니다. 조건을 좁혀 주세요'))
    ).toBe('질문이 너무 무겁습니다. 조건을 좁혀 주세요');
  });

  it('429 는 다른 질문을 계산하고 있다는 뜻이다', () => {
    expect(screenMessage(error(429))).toBe(
      '다른 질문을 계산하고 있습니다. 잠시 뒤 다시 눌러 주세요'
    );
  });

  it('서버가 꺼져 있다고 한 503 은 기능이 꺼져 있다는 뜻이다', () => {
    const off = new CustomError({
      message: '요청을 처리하지 못했습니다',
      statusCode: 503,
      response: { message: '고객 장부 질의가 켜져 있지 않습니다' },
    });
    expect(screenMessage(off)).toBe('고객 장부 질의가 꺼져 있습니다');
  });

  it('그 밖의 503 은 꺼졌다고 하지 않는다 — 서버가 막 떠서 권한을 아직 못 읽었을 때도 503 이다', () => {
    const starting = new CustomError({
      message: '요청을 처리하지 못했습니다',
      statusCode: 503,
      response: { message: 'Permission data is not loaded yet' },
    });
    expect(screenMessage(starting)).toBe('답을 가져오지 못했습니다');
    expect(screenMessage(error(503))).toBe('답을 가져오지 못했습니다');
  });

  it('422 는 AI 가 질문을 처리하지 않았다는 뜻이다', () => {
    expect(screenMessage(error(422))).toBe(
      'AI 가 이 질문을 처리하지 않았습니다'
    );
  });

  it('502 는 질문을 읽지 못했다는 뜻이다 — AI 나 장부 서버가 답하지 않았다', () => {
    expect(screenMessage(error(502))).toBe(
      '질문을 읽지 못했습니다. 잠시 뒤 다시 물어 주세요'
    );
  });

  it('403 은 공용 권한 안내가 처리한다', () => {
    expect(screenMessage(error(403))).toBeNull();
  });

  it('그 밖은 가져오지 못했다고만 한다', () => {
    expect(screenMessage(error(500))).toBe('답을 가져오지 못했습니다');
    expect(screenMessage(new Error('network'))).toBe(
      '답을 가져오지 못했습니다'
    );
    expect(screenMessage(undefined)).toBe('답을 가져오지 못했습니다');
  });
});

describe('shownRun', () => {
  const run = (specId: string, zoom: 'y' | 'm'): LedgerRun => ({
    specId,
    zoom,
    bin: null,
    result: {
      today: '2026-12-20',
      measures: [],
      answer: [],
      total: 0,
      columns: [],
      rows: [],
      cells: [],
      trend: [],
      query: '',
      ms: 0,
    },
  });

  it('새 답이 있으면 새 답이다', () => {
    const next = run('a', 'y');
    expect(shownRun(run('a', 'm'), next, 'a')).toBe(next);
  });

  it('단위·묶음을 바꾸는 중이거나 오류가 났으면 같은 질문의 앞 답을 남긴다', () => {
    const last = run('a', 'm');
    expect(shownRun(last, null, 'a')).toBe(last);
  });

  it('질문이 바뀌었으면 앞 답을 남기지 않는다 — 새 질문 아래 남의 답이 보인다', () => {
    expect(shownRun(run('a', 'm'), null, 'b')).toBeNull();
  });

  it('아직 답이 없으면 없다', () => {
    expect(shownRun(null, null, 'a')).toBeNull();
  });
});

describe('askNotice', () => {
  const spec: LedgerSpecView = { shape: 'number' };

  it('담을 수 없는 질문은 이유를 안내 줄로 — 오류 줄이 아니다', () => {
    expect(
      askNotice({
        outcome: { kind: 'cannot', reason: '고객 등급은 장부에 없습니다' },
        error: null,
      })
    ).toEqual({
      tone: 'info',
      text: '고객 등급은 장부에 없습니다',
      retry: false,
    });
  });

  it('두 번 묻고도 명세가 틀렸으면 정해진 문구의 오류 줄이고 [다시] 가 없다 — 같은 글을 다시 보내면 모델만 두 번 더 부른다', () => {
    expect(
      askNotice({
        outcome: { kind: 'failed', detail: 'measures[0]: unknown' },
        error: null,
      })
    ).toEqual({
      tone: 'error',
      text: '질문을 명세로 옮기지 못했습니다. 다르게 물어 주세요',
      retry: false,
    });
  });

  it('던진 오류는 공용 문구로 오류 줄이고 [다시] 가 있다', () => {
    expect(askNotice({ outcome: undefined, error: error(502) })).toEqual({
      tone: 'error',
      text: '질문을 읽지 못했습니다. 잠시 뒤 다시 물어 주세요',
      retry: true,
    });
    expect(askNotice({ outcome: undefined, error: error(429) })?.retry).toBe(
      true
    );
  });

  it('403 은 띄우지 않는다 — 공용 권한 안내가 처리한다', () => {
    expect(askNotice({ outcome: undefined, error: error(403) })).toBeNull();
  });

  it('답을 받았거나 아직 묻지 않았으면 띄울 것이 없다', () => {
    expect(
      askNotice({
        outcome: {
          kind: 'ok',
          item: { id: 'q1', question: '지어낸 질문', spec },
        },
        error: null,
      })
    ).toBeNull();
    expect(askNotice({ outcome: undefined, error: null })).toBeNull();
  });
});

describe('computeError', () => {
  it('계산 오류가 있으면 그것이다 — 예시 오류가 가리지 않는다', () => {
    expect(computeError({ run: error(429), examples: error(500) })).toEqual({
      which: 'run',
      text: '다른 질문을 계산하고 있습니다. 잠시 뒤 다시 눌러 주세요',
    });
  });

  it('계산 오류가 없을 때만 예시 오류를 띄운다', () => {
    expect(computeError({ run: null, examples: error(500) })).toEqual({
      which: 'examples',
      text: '답을 가져오지 못했습니다',
    });
  });

  it('계산 오류가 띄우지 않는 것(403)이면 예시 오류를 본다', () => {
    expect(computeError({ run: error(403), examples: error(500) })).toEqual({
      which: 'examples',
      text: '답을 가져오지 못했습니다',
    });
  });

  it('둘 다 없으면 띄울 것이 없다', () => {
    expect(computeError({ run: null, examples: null })).toBeNull();
  });
});

describe('canAsk', () => {
  it('앞뒤 공백을 뺀 글이 1~500자면 물을 수 있다', () => {
    expect(canAsk('올해 많이 산 고객')).toBe(true);
    expect(canAsk('  가  ')).toBe(true);
    expect(canAsk('가'.repeat(500))).toBe(true);
  });

  it('비었거나 공백뿐이면 물을 수 없다', () => {
    expect(canAsk('')).toBe(false);
    expect(canAsk('   ')).toBe(false);
  });

  it('500자를 넘으면 물을 수 없다 — 서버도 받지 않는다', () => {
    expect(canAsk('가'.repeat(501))).toBe(false);
  });
});
