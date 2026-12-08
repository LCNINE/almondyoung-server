import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import type { SearchDictionaryEntry } from '../db/schema';
import { SearchDictionaryManager } from './search-dictionary.manager';
import type { SearchDictionaryRepository } from './search-dictionary.repository';
import type { SearchDictionaryService } from '../query/search-dictionary.service';

const entry = (over: Partial<SearchDictionaryEntry>): SearchDictionaryEntry => ({
  id: 'e0',
  kind: 'one_way',
  sourceTerm: null,
  sourceNorm: null,
  terms: [],
  status: 'active',
  origin: 'human',
  evidenceCount: null,
  memo: null,
  createdBy: null,
  updatedBy: null,
  createdAt: new Date('2026-12-01T00:00:00Z'),
  updatedAt: new Date('2026-12-01T00:00:00Z'),
  ...over,
});

describe('SearchDictionaryManager', () => {
  let repo: jest.Mocked<Pick<SearchDictionaryRepository, 'list' | 'findById' | 'insert' | 'update' | 'remove'>>;
  let dictionary: { load: jest.Mock };
  let manager: SearchDictionaryManager;

  beforeEach(() => {
    repo = { list: jest.fn(), findById: jest.fn(), insert: jest.fn(), update: jest.fn(), remove: jest.fn() };
    dictionary = { load: jest.fn().mockResolvedValue(undefined) };
    manager = new SearchDictionaryManager(
      repo as unknown as SearchDictionaryRepository,
      dictionary as unknown as SearchDictionaryService,
    );
  });

  it('등록: 정리한 값으로 사용·사람 상태의 행을 넣고 메모리 사전을 다시 읽는다', async () => {
    repo.list.mockResolvedValue([]);
    repo.insert.mockImplementation(async (v) => entry({ ...v, id: 'e1' }));
    await manager.create({ kind: 'one_way', sourceTerm: ' 쌍 테 ', terms: ['쌍꺼풀 테이프'] }, 'admin-1');
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: 'one_way',
        sourceTerm: '쌍 테',
        sourceNorm: '쌍테',
        terms: ['쌍꺼풀 테이프'],
        status: 'active',
        origin: 'human',
        createdBy: 'admin-1',
        updatedBy: 'admin-1',
      }),
    );
    expect(dictionary.load).toHaveBeenCalledTimes(1);
  });

  it('같은 손님 말(정규화)이 이미 있으면 ConflictError — 거절된 항목이어도', async () => {
    repo.list.mockResolvedValue([entry({ id: 'e0', kind: 'one_way', sourceNorm: '쌍테', status: 'rejected' })]);
    await expect(manager.create({ kind: 'one_way', sourceTerm: '쌍 테', terms: ['테이프'] }, 'a')).rejects.toThrow(
      ConflictError,
    );
    expect(repo.insert).not.toHaveBeenCalled();
  });

  it('낱말이 같은 묶음이 이미 있으면 ConflictError', async () => {
    repo.list.mockResolvedValue([entry({ id: 'e0', kind: 'group', terms: ['알콜', 'Alcohol'] })]);
    await expect(manager.create({ kind: 'group', terms: ['alcohol', '알 콜'] }, 'a')).rejects.toThrow(ConflictError);
  });

  it('한쪽 방향의 손님 말이 기존 묶음의 낱말이면 ConflictError', async () => {
    repo.list.mockResolvedValue([entry({ id: 'g', kind: 'group', terms: ['롯드', '로드', '롯트'] })]);
    await expect(manager.create({ kind: 'one_way', sourceTerm: '롯 드', terms: ['x1'] }, 'a')).rejects.toThrow(
      ConflictError,
    );
  });

  it('낱말 하나를 기존 묶음과 나누는 묶음이면 ConflictError', async () => {
    repo.list.mockResolvedValue([entry({ id: 'g', kind: 'group', terms: ['롯드', '로드'] })]);
    await expect(manager.create({ kind: 'group', terms: ['로드', '막대'] }, 'a')).rejects.toThrow(ConflictError);
  });

  it('낱말이 기존 한쪽 방향의 손님 말이면 ConflictError, 메시지에 겹친 말이 든다', async () => {
    repo.list.mockResolvedValue([
      entry({ id: 'o', kind: 'one_way', sourceTerm: '쌍테', sourceNorm: '쌍테', terms: ['테이프'] }),
    ]);
    await expect(manager.create({ kind: 'group', terms: ['쌍 테', '쌍꺼풀'] }, 'a')).rejects.toThrow(/쌍테/);
  });

  it('한쪽 방향의 찾을 말이 기존 묶음의 낱말이어도 된다', async () => {
    repo.list.mockResolvedValue([entry({ id: 'g', kind: 'group', terms: ['롯드', '로드'] })]);
    repo.insert.mockImplementation(async (v) => entry({ ...v, id: 'e1' }));
    await manager.create({ kind: 'one_way', sourceTerm: '펌봉', terms: ['롯드'] }, 'a');
    expect(repo.insert).toHaveBeenCalled();
  });

  it('수정: 묶음이 자기 낱말을 그대로 두면 겹침이 아니다', async () => {
    const existing = entry({ id: 'g', kind: 'group', terms: ['롯드', '로드'] });
    repo.findById.mockResolvedValue(existing);
    repo.list.mockResolvedValue([existing]);
    repo.update.mockResolvedValue(existing);
    await manager.update('g', { kind: 'group', terms: ['롯드', '로드', '롯트'] }, 'a');
    expect(repo.update).toHaveBeenCalled();
  });

  it('수정: 자기 자신과는 겹침으로 치지 않는다', async () => {
    const existing = entry({ id: 'e0', kind: 'one_way', sourceTerm: '쌍테', sourceNorm: '쌍테', terms: ['테이프'] });
    repo.findById.mockResolvedValue(existing);
    repo.list.mockResolvedValue([existing]);
    repo.update.mockResolvedValue({ ...existing, terms: ['쌍꺼풀 테이프'] });
    await manager.update('e0', { kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍꺼풀 테이프'] }, 'admin-2');
    expect(repo.update).toHaveBeenCalledWith(
      'e0',
      expect.objectContaining({ terms: ['쌍꺼풀 테이프'], updatedBy: 'admin-2' }),
    );
    expect(dictionary.load).toHaveBeenCalledTimes(1);
  });

  it('수정: 없는 id 는 NotFoundError, 종류를 바꾸면 BadRequestError', async () => {
    repo.findById.mockResolvedValueOnce(undefined);
    await expect(manager.update('x', { kind: 'group', terms: ['가나', '다라'] }, 'a')).rejects.toThrow(NotFoundError);
    repo.findById.mockResolvedValueOnce(entry({ id: 'e0', kind: 'one_way' }));
    await expect(manager.update('e0', { kind: 'group', terms: ['가나', '다라'] }, 'a')).rejects.toThrow(
      BadRequestError,
    );
  });

  it('삭제: 없는 id 는 NotFoundError, 지우면 메모리 사전을 다시 읽는다', async () => {
    repo.remove.mockResolvedValueOnce(false);
    await expect(manager.remove('x')).rejects.toThrow(NotFoundError);
    repo.remove.mockResolvedValueOnce(true);
    await manager.remove('e0');
    expect(dictionary.load).toHaveBeenCalledTimes(1);
  });

  it('입력이 틀리면 저장소를 부르기 전에 BadRequestError', async () => {
    await expect(manager.create({ kind: 'one_way', sourceTerm: '쌍테', terms: ['쌍 테'] }, 'a')).rejects.toThrow(
      BadRequestError,
    );
    expect(repo.list).not.toHaveBeenCalled();
  });
});
