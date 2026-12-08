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
