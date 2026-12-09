import { Logger } from '@nestjs/common';
import { SearchDictionaryEntry } from '../db/schema';
import { SearchDictionaryRepository } from '../dictionary/search-dictionary.repository';
import {
  DictionaryEntry,
  expandWithEntries,
  MAX_ALTERNATIVES,
  SearchDictionaryService,
} from './search-dictionary.service';

const entries: DictionaryEntry[] = [
  { from: '글루', to: ['접착제'] },
  { from: '쌍테', to: ['쌍꺼풀 테이프'] },
  { from: '코스', to: ['코스메틱'] },
];

describe('expandWithEntries', () => {
  it('원래 검색어가 항상 첫 번째', () => {
    expect(expandWithEntries('글루', entries)[0]).toBe('글루');
  });

  it('검색어 전체가 일치하면 푼다', () => {
    expect(expandWithEntries('쌍테', entries)).toEqual(['쌍테', '쌍꺼풀 테이프']);
  });

  it('공백으로 나뉜 낱말 하나가 일치하면 그 낱말만 바꾼다', () => {
    expect(expandWithEntries('노몬드 글루', entries)).toEqual(['노몬드 글루', '노몬드 접착제']);
  });

  it('낱말 속 부분일치는 풀지 않는다', () => {
    expect(expandWithEntries('코스메틱', entries)).toEqual(['코스메틱']);
  });

  it('대소문자·앞뒤 공백을 무시한다', () => {
    expect(expandWithEntries('  ALCOHOL ', [{ from: 'alcohol', to: ['알콜'] }])).toEqual(['ALCOHOL', '알콜']);
  });

  it('띄어 쓴 검색어 전체도 공백을 지우고 견준다', () => {
    expect(expandWithEntries('쌍 테', entries)).toEqual(['쌍 테', '쌍꺼풀 테이프']);
  });

  it(`대안은 원래 검색어 포함 ${MAX_ALTERNATIVES}개까지`, () => {
    const many = [{ from: '롯드', to: Array.from({ length: 10 }, (_, i) => `대안${i}`) }];
    expect(expandWithEntries('롯드', many)).toHaveLength(MAX_ALTERNATIVES);
  });

  it('같은 대안을 두 번 싣지 않는다', () => {
    const dup = [{ from: '글루', to: ['접착제', '접착제'] }];
    expect(expandWithEntries('글루', dup)).toEqual(['글루', '접착제']);
  });

  it('빈 검색어는 빈 배열', () => {
    expect(expandWithEntries('   ', entries)).toEqual([]);
  });

  it('사전에 없는 말은 원래 검색어만', () => {
    expect(expandWithEntries('테이프', entries)).toEqual(['테이프']);
  });
});

// 서비스가 읽는 세 칸(kind·sourceTerm·terms)만 채운다.
const row = (over: Partial<SearchDictionaryEntry>) =>
  ({ kind: 'group', sourceTerm: null, terms: [], ...over }) as SearchDictionaryEntry;
const repo = { findActive: jest.fn<Promise<SearchDictionaryEntry[]>, []>() };
const make = () => new SearchDictionaryService(repo as unknown as SearchDictionaryRepository);

describe('SearchDictionaryService', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    repo.findActive.mockReset();
    jest.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  it('읽기 전에는 원래 검색어만 돌려준다', () => {
    expect(make().expand('알콜')).toEqual(['알콜']);
  });

  it('읽은 뒤에는 사용 중인 항목으로 푼다', async () => {
    repo.findActive.mockResolvedValue([
      row({ terms: ['알콜', '에탄올'] }),
      row({ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] }),
    ]);
    const service = make();
    await service.load();
    expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
    expect(service.expand('쌍테')).toEqual(['쌍테', '쌍꺼풀 테이프']);
  });

  it('읽기에 실패해도 던지지 않고 가진 사전을 그대로 쓴다', async () => {
    repo.findActive
      .mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })])
      .mockRejectedValueOnce(new Error('db down'));
    const service = make();
    await service.load();
    await expect(service.load()).resolves.toBeUndefined();
    expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
  });

  it('첫 읽기가 실패하면 60초 뒤 다시 읽어 회복한다', async () => {
    repo.findActive
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })]);
    const service = make();
    await service.load();
    await service.refreshIfStale();
    expect(repo.findActive).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(60_000);
    await service.refreshIfStale();
    expect(service.expand('알콜')).toEqual(['알콜', '에탄올']);
  });

  it('60초 안에는 다시 읽지 않는다', async () => {
    repo.findActive.mockResolvedValue([]);
    const service = make();
    await service.load();
    jest.advanceTimersByTime(59_000);
    await service.refreshIfStale();
    expect(repo.findActive).toHaveBeenCalledTimes(1);
  });

  it('지운 항목은 다음 읽기에서 사라진다', async () => {
    repo.findActive.mockResolvedValueOnce([row({ terms: ['알콜', '에탄올'] })]).mockResolvedValueOnce([]);
    const service = make();
    await service.load();
    await service.load();
    expect(service.expand('알콜')).toEqual(['알콜']);
  });

  it('읽는 중에 또 부르면 그 읽기를 함께 기다린다', async () => {
    repo.findActive.mockResolvedValue([]);
    const service = make();
    await Promise.all([service.load(), service.load(), service.refreshIfStale()]);
    expect(repo.findActive).toHaveBeenCalledTimes(1);
  });
});
