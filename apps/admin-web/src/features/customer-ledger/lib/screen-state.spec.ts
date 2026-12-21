import { CustomError } from '@/lib/api/customError';
import type { LedgerRun } from '@/lib/services/analytics/ledger';
import { screenMessage, shownRun } from './screen-state';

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
