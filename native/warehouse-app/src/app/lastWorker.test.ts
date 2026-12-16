import { describe, expect, it } from 'vitest';
import { createMemoryPrefs } from '../core/data/devicePrefs';
import {
  forgetLastWorker,
  lastUsedText,
  readLastWorker,
  touchLastWorker,
} from './lastWorker';

describe('lastWorker', () => {
  it('이름과 시각을 적고 읽는다', () => {
    const prefs = createMemoryPrefs();
    touchLastWorker('정중식', prefs, 1000);

    expect(readLastWorker(prefs)).toEqual({ name: '정중식', at: 1000 });
  });

  it('이름을 모르면 남은 이름에 시각만 새로 적는다', () => {
    const prefs = createMemoryPrefs();
    touchLastWorker('정중식', prefs, 1000);
    touchLastWorker(null, prefs, 2000);

    expect(readLastWorker(prefs)).toEqual({ name: '정중식', at: 2000 });
  });

  it('남은 이름도 없으면 아무것도 적지 않는다', () => {
    const prefs = createMemoryPrefs();
    touchLastWorker(null, prefs, 2000);

    expect(readLastWorker(prefs)).toBeNull();
  });

  it('지우면 없다, 깨진 값도 없다', () => {
    const prefs = createMemoryPrefs({ 'almondwms.lastWorker': '{"name":1}' });
    expect(readLastWorker(prefs)).toBeNull();

    touchLastWorker('정중식', prefs, 1000);
    forgetLastWorker(prefs);
    expect(readLastWorker(prefs)).toBeNull();
  });
});

describe('lastUsedText', () => {
  const now = new Date('2026-12-16T09:00:00+09:00');

  it('오늘·어제는 서울 시각, 그 전은 날짜', () => {
    expect(lastUsedText(Date.parse('2026-12-16T08:05:00+09:00'), now)).toBe(
      '오늘 08:05'
    );
    expect(lastUsedText(Date.parse('2026-12-15T18:02:00+09:00'), now)).toBe(
      '어제 18:02'
    );
    expect(lastUsedText(Date.parse('2026-12-14T23:59:00+09:00'), now)).toBe(
      '12월 14일'
    );
  });

  it('UTC 로는 같은 날이어도 서울 날짜로 가른다', () => {
    expect(lastUsedText(Date.parse('2026-12-15T23:30:00+09:00'), now)).toBe(
      '어제 23:30'
    );
  });
});
