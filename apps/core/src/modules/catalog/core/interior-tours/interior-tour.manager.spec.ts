import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { TenantContextMissingError } from '../../../../platform/tenancy/core-tenant-db-router';
import { InteriorTourManager } from './interior-tour.manager';
import { CreateInteriorTourDto } from './dto';
import { InteriorTourEntity } from '../../schema/catalog.schema.types';

function makeTour(overrides: Partial<InteriorTourEntity> = {}): InteriorTourEntity {
  return {
    id: 'tour-1',
    name: '매장',
    categoryId: 'cat-1',
    photoFileIds: ['p1'],
    modelFileId: null,
    modelFileName: null,
    modelSizeBytes: null,
    siteUrl: null,
    siteFileName: null,
    siteSizeBytes: null,
    contactName: null,
    contactPhone: null,
    contactId: null,
    areaBand: null,
    isPublished: true,
    sortOrder: 0,
    createdAt: new Date('2026-12-01T00:00:00.000Z'),
    updatedAt: new Date('2026-12-01T00:00:00.000Z'),
    createdBy: null,
    updatedBy: null,
    ...overrides,
  };
}

type Writable<T> = Promise<T> & { returning: () => Promise<unknown[]> };

function writable(rows: unknown[]): Writable<undefined> {
  const result = Promise.resolve(undefined) as Writable<undefined>;
  result.returning = () => Promise.resolve(rows);

  return result;
}

const BUCKET = 'acme-public';
const SITE_ID = '019e0000-0000-7000-8000-00000000a001';
const SITE_URL = `https://${BUCKET}.s3.ap-northeast-2.amazonaws.com/interior/sites/${SITE_ID}/index.html`;

function makeTenancy(tenantId: string | undefined = 'tenant-a') {
  const tenant = { tenantId: () => tenantId };
  const tenancy = { tenants: { find: (id: string) => (id === 'tenant-a' ? { id, publicBucket: BUCKET } : undefined) } };

  return [tenant as never, tenancy as never] as const;
}

function makeManager(
  options: { categoryExists?: boolean; minSortOrder?: number | null; tourIds?: string[]; tenantId?: string } = {},
) {
  const inserted: Record<string, unknown>[] = [];
  const updated: Record<string, unknown>[] = [];
  const deleted: string[] = [];
  let deleteReturns: unknown[] = [{ id: 'tour-1' }];

  const tx = {
    insert: () => ({
      values: (values: Record<string, unknown> | Record<string, unknown>[]) => {
        const rows = [values].flat();
        inserted.push(...rows);

        return writable([{ ...makeTour(), ...rows[0] }]);
      },
    }),
    update: () => ({
      set: (values: Record<string, unknown>) => ({
        where: () => {
          updated.push(values);

          return writable([{ ...makeTour(), ...values }]);
        },
      }),
    }),
    delete: () => ({
      where: () => {
        deleted.push('x');

        return writable(deleteReturns);
      },
    }),
  };

  const db = { run: (cb: (trx: typeof tx) => Promise<unknown>, t?: typeof tx) => cb(t ?? tx) };
  const reader = {
    categoryExists: jest.fn().mockResolvedValue(options.categoryExists ?? true),
    findMinSortOrder: jest.fn().mockResolvedValue(options.minSortOrder ?? null),
    lockTourIds: jest.fn().mockResolvedValue(options.tourIds ?? []),
    lockCategoryNames: jest.fn().mockResolvedValue([
      { id: 'cat-1', name: '미용실' },
      { id: 'cat-2', name: '네일샵' },
    ]),
    countToursByCategory: jest.fn().mockResolvedValue(new Map<string, number>()),
    findEntityById: jest.fn().mockResolvedValue(makeTour()),
    findContactById: jest.fn().mockResolvedValue({ id: 'contact-1', name: '홈랩스 대표', phone: '010-0000-0000' }),
  };

  const manager = new InteriorTourManager(db as never, reader as never, ...makeTenancy(options.tenantId));

  return {
    manager,
    reader,
    inserted,
    updated,
    deleted,
    setDeleteReturns: (rows: unknown[]) => {
      deleteReturns = rows;
    },
  };
}

const KNOWN = ['cat-1', 'cat-2'];

const VALID_CREATE: CreateInteriorTourDto = { name: '매장', categoryId: 'cat-1', photoFileIds: ['p1'] };

function pgError(code: string): Error {
  return new Error('wrapped', { cause: Object.assign(new Error('pg'), { code }) });
}

function failingManager(failing: 'insert' | 'update' | 'delete', code: string) {
  const fail = () => Promise.reject(pgError(code));
  const ok = () => writable([makeTour()]);
  const tx = {
    insert: () => ({ values: () => (failing === 'insert' ? { returning: fail } : ok()) }),
    update: () => ({
      set: () => ({ where: () => (failing === 'update' ? { returning: fail, then: undefined } : ok()) }),
    }),
    delete: () => ({ where: () => (failing === 'delete' ? fail() : ok()) }),
  };
  const db = { run: (cb: (trx: typeof tx) => Promise<unknown>) => cb(tx) };
  const reader = {
    categoryExists: jest.fn().mockResolvedValue(true),
    findMinSortOrder: jest.fn().mockResolvedValue(null),
    findEntityById: jest.fn().mockResolvedValue(makeTour()),
    lockCategoryNames: jest.fn().mockResolvedValue([{ id: 'cat-1', name: '미용실' }]),
    countToursByCategory: jest.fn().mockResolvedValue(new Map()),
  };

  return new InteriorTourManager(db as never, reader as never, ...makeTenancy());
}

describe('InteriorTourManager 경합', () => {
  it('create 중 업종이 지워져 FK 가 깨지면 업종 없음으로 바꾼다', async () => {
    await expect(failingManager('insert', '23503').create(VALID_CREATE)).rejects.toThrow(
      new BadRequestError('업종을 찾을 수 없습니다.'),
    );
  });

  it('update 중 업종이 지워져 FK 가 깨지면 업종 없음으로 바꾼다', async () => {
    await expect(failingManager('update', '23503').update('tour-1', { categoryId: 'cat-1' })).rejects.toThrow(
      new BadRequestError('업종을 찾을 수 없습니다.'),
    );
  });

  it('FK 가 아닌 오류는 그대로 던진다', async () => {
    await expect(failingManager('insert', '40001').create(VALID_CREATE)).rejects.toThrow('wrapped');
  });

  it('업종을 지우는 사이 매장이 생겨 FK 가 깨지면 충돌로 바꾼다', async () => {
    await expect(failingManager('delete', '23503').syncCategories([], ['cat-1'])).rejects.toThrow(
      new ConflictError('업종에 매장이 있어 지울 수 없습니다.'),
    );
  });
});

describe('InteriorTourManager', () => {
  describe('create', () => {
    it('없는 업종이면 거부한다', async () => {
      const { manager } = makeManager({ categoryExists: false });

      await expect(manager.create(VALID_CREATE)).rejects.toThrow(new BadRequestError('업종을 찾을 수 없습니다.'));
    });

    it('sortOrder 를 현재 최솟값 - 1 로 맨 위에 넣는다', async () => {
      const { manager, inserted } = makeManager({ minSortOrder: 3 });

      await manager.create(VALID_CREATE);

      expect(inserted[0]).toMatchObject({ sortOrder: 2 });
    });

    it('다른 테넌트 버킷 주소의 투어 사이트는 만들기도 거부한다', async () => {
      const { manager } = makeManager();
      const other = SITE_URL.replace(BUCKET, 'other-public');

      await expect(manager.create({ ...VALID_CREATE, siteUrl: other })).rejects.toThrow(
        new BadRequestError('투어 사이트 주소가 올바르지 않습니다.'),
      );
    });

    it('빈 문자열 투어 사이트 주소는 만들기도 거부한다', async () => {
      const { manager } = makeManager();

      await expect(manager.create({ ...VALID_CREATE, siteUrl: '' })).rejects.toThrow(
        new BadRequestError('투어 사이트 주소가 올바르지 않습니다.'),
      );
    });

    it('투어 사이트 주소가 없으면 파일명·용량도 비워 넣는다', async () => {
      const { manager, inserted } = makeManager();

      await manager.create({ ...VALID_CREATE, siteFileName: 'a.zip', siteSizeBytes: 5 });

      expect(inserted[0]).toMatchObject({ siteUrl: null, siteFileName: null, siteSizeBytes: null });
    });

    it('첫 매장은 sortOrder 0 이다', async () => {
      const { manager, inserted } = makeManager({ minSortOrder: null });

      await manager.create(VALID_CREATE);

      expect(inserted[0]).toMatchObject({ sortOrder: 0 });
    });

    it('연락처가 없으면 연락처 칸을 모두 비운다', async () => {
      const { manager, inserted } = makeManager();

      await manager.create(VALID_CREATE);

      expect(inserted[0]).toMatchObject({ contactId: null, contactName: null, contactPhone: null });
    });

    it('고른 연락처의 이름과 번호를 옛 칸에도 같이 쓴다', async () => {
      const { manager, inserted } = makeManager();

      await manager.create({ ...VALID_CREATE, contactId: 'contact-1' });

      expect(inserted[0]).toMatchObject({
        contactId: 'contact-1',
        contactName: '홈랩스 대표',
        contactPhone: '010-0000-0000',
      });
    });

    it('없는 연락처를 고르면 거부한다', async () => {
      const { manager, reader } = makeManager();
      reader.findContactById.mockResolvedValue(null);

      await expect(manager.create({ ...VALID_CREATE, contactId: 'contact-9' })).rejects.toThrow(
        new BadRequestError('상담 연락처를 찾을 수 없습니다.'),
      );
    });
  });

  describe('update', () => {
    it('없는 업종으로 바꾸면 거부한다', async () => {
      const { manager } = makeManager({ categoryExists: false });

      await expect(manager.update('tour-1', { categoryId: 'cat-9' })).rejects.toThrow(
        new BadRequestError('업종을 찾을 수 없습니다.'),
      );
    });

    it('연락처를 null 로 보내면 연락처 칸을 모두 비운다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { contactId: null });

      expect(updated[0]).toMatchObject({ contactId: null, contactName: null, contactPhone: null });
    });

    it('보내지 않은 필드는 건드리지 않는다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { isPublished: false });

      expect(updated[0]).toMatchObject({ isPublished: false });
      expect(updated[0]).not.toHaveProperty('name');
    });

    it('isPublished 만 보내면 isPublished 와 감사 필드만 쓴다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { isPublished: false }, 'actor-1');

      expect(Object.keys(updated[0] ?? {}).sort()).toEqual(['isPublished', 'updatedAt', 'updatedBy']);
    });

    it('연락처를 보내지 않으면 연락처를 읽지도 쓰지도 않는다', async () => {
      const { manager, reader, updated } = makeManager();

      await manager.update('tour-1', { isPublished: false });

      expect(reader.findContactById).not.toHaveBeenCalled();
      expect(updated[0]).not.toHaveProperty('contactId');
      expect(updated[0]).not.toHaveProperty('contactName');
    });

    it('투어 사이트를 비우면 파일명과 용량도 비운다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { siteUrl: null });

      expect(updated[0]).toMatchObject({ siteUrl: null, siteFileName: null, siteSizeBytes: null });
    });

    it('우리 저장소 주소의 투어 사이트는 저장한다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { siteUrl: SITE_URL, siteFileName: 'tour.zip', siteSizeBytes: 10 });

      expect(updated[0]).toMatchObject({ siteUrl: SITE_URL, siteFileName: 'tour.zip', siteSizeBytes: 10 });
    });

    it('다른 테넌트 버킷 주소의 투어 사이트는 거부한다', async () => {
      const { manager } = makeManager();
      const other = SITE_URL.replace(BUCKET, 'other-public');

      await expect(manager.update('tour-1', { siteUrl: other })).rejects.toThrow(
        new BadRequestError('투어 사이트 주소가 올바르지 않습니다.'),
      );
    });

    it('빈 문자열 투어 사이트 주소는 거부한다', async () => {
      const { manager } = makeManager();

      await expect(manager.update('tour-1', { siteUrl: '' })).rejects.toThrow(
        new BadRequestError('투어 사이트 주소가 올바르지 않습니다.'),
      );
    });

    it('주소 없이 파일명·용량만 보내면 그 칸을 건드리지 않는다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { siteFileName: 'x.zip', siteSizeBytes: 9 });

      expect(updated[0]).not.toHaveProperty('siteUrl');
      expect(updated[0]).not.toHaveProperty('siteFileName');
      expect(updated[0]).not.toHaveProperty('siteSizeBytes');
    });

    it('주소만 바꾸면 파일명·용량은 비운다', async () => {
      const { manager, updated } = makeManager();

      await manager.update('tour-1', { siteUrl: SITE_URL });

      expect(updated[0]).toMatchObject({ siteUrl: SITE_URL, siteFileName: null, siteSizeBytes: null });
    });

    it('테넌트 맥락이 없으면 투어 사이트 주소를 검사하지 못하고 거부한다', async () => {
      const { manager } = makeManager({ tenantId: '' });

      await expect(manager.update('tour-1', { siteUrl: SITE_URL })).rejects.toBeInstanceOf(TenantContextMissingError);
    });
  });

  describe('reorder', () => {
    it('ids 집합이 현재 전체와 다르면 거부한다', async () => {
      const { manager } = makeManager({ tourIds: ['a', 'b', 'c'] });

      await expect(manager.reorder(['a', 'b'])).rejects.toThrow(
        new BadRequestError('목록이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요.'),
      );
    });

    it('중복 id 를 거부한다', async () => {
      const { manager } = makeManager({ tourIds: ['a', 'b'] });

      await expect(manager.reorder(['a', 'a'])).rejects.toThrow(BadRequestError);
    });

    it('목록을 잠근 뒤에 집합을 확인한다', async () => {
      const { manager, reader } = makeManager({ tourIds: ['a'] });

      await manager.reorder(['a']);

      expect(reader.lockTourIds).toHaveBeenCalledTimes(1);
    });

    it('집합이 같으면 인덱스대로 sortOrder 를 쓴다', async () => {
      const { manager, updated } = makeManager({ tourIds: ['a', 'b'] });

      await manager.reorder(['b', 'a']);

      expect(updated.map((u) => u.sortOrder)).toEqual([0, 1]);
    });
  });

  describe('syncCategories', () => {
    it('지울 업종에 매장이 있으면 거부한다', async () => {
      const { manager, reader, deleted } = makeManager();
      reader.countToursByCategory.mockResolvedValue(new Map([['cat-2', 4]]));

      await expect(manager.syncCategories([{ id: 'cat-1', name: '미용실' }], KNOWN)).rejects.toThrow(
        new ConflictError('"네일샵" 업종에 매장이 있어 지울 수 없습니다.'),
      );
      expect(deleted).toHaveLength(0);
    });

    it('클라이언트가 보지 못한 업종이 생겼으면 충돌로 거부하고 아무것도 쓰지 않는다', async () => {
      const { manager, deleted, updated } = makeManager();

      await expect(manager.syncCategories([{ id: 'cat-1', name: '미용실' }], ['cat-1'])).rejects.toThrow(
        new ConflictError('업종 목록이 바뀌었습니다. 새로고침한 뒤 다시 시도하세요.'),
      );
      expect(deleted).toHaveLength(0);
      expect(updated).toHaveLength(0);
    });

    it('클라이언트가 본 업종이 지워졌어도 충돌로 거부한다', async () => {
      const { manager } = makeManager();

      await expect(manager.syncCategories([], ['cat-1', 'cat-2', 'cat-3'])).rejects.toBeInstanceOf(ConflictError);
    });

    it('알고 있는 id 와 현재 id 가 같으면 진행한다', async () => {
      const { manager } = makeManager();

      await expect(
        manager.syncCategories([{ id: 'cat-1', name: '미용실' }], ['cat-2', 'cat-1']),
      ).resolves.toBeUndefined();
    });

    it('매장이 없는 업종은 지운다', async () => {
      const { manager, deleted } = makeManager();

      await manager.syncCategories([{ id: 'cat-1', name: '미용실' }], KNOWN);

      expect(deleted).toHaveLength(1);
    });

    it('이름 바꾸기 체인(A→B, B→C)은 임시 이름을 거쳐 순서와 무관하게 적용한다', async () => {
      const { manager, updated } = makeManager();

      await manager.syncCategories(
        [
          { id: 'cat-1', name: '네일샵' },
          { id: 'cat-2', name: '속눈썹' },
        ],
        KNOWN,
      );

      expect(updated.map((u) => u.name)).toEqual(['__tmp__cat-1', '__tmp__cat-2', '네일샵', '속눈썹']);
      expect(updated.slice(2).map((u) => u.sortOrder)).toEqual([0, 1]);
    });

    it('이름 맞바꾸기(A↔B)도 임시 이름을 먼저 준다', async () => {
      const { manager, updated } = makeManager();

      await manager.syncCategories(
        [
          { id: 'cat-1', name: '네일샵' },
          { id: 'cat-2', name: '미용실' },
        ],
        KNOWN,
      );

      expect(updated.map((u) => u.name)).toEqual(['__tmp__cat-1', '__tmp__cat-2', '네일샵', '미용실']);
    });

    it('동시 저장으로 이름 unique 가 깨지면 충돌로 바꾼다', async () => {
      const unique = Object.assign(new Error('dup'), { code: '23505' });
      const failingDb = {
        run: (cb: (trx: unknown) => Promise<unknown>) =>
          cb({
            insert: () => ({ values: () => Promise.reject(new Error('wrapped', { cause: unique })) }),
            update: () => ({ set: () => ({ where: () => Promise.resolve() }) }),
            delete: () => ({ where: () => Promise.resolve() }),
          }),
      };
      const reader = {
        lockCategoryNames: jest.fn().mockResolvedValue([{ id: 'cat-1', name: '미용실' }]),
        countToursByCategory: jest.fn().mockResolvedValue(new Map()),
      };
      const failing = new InteriorTourManager(failingDb as never, reader as never, ...makeTenancy());

      await expect(
        failing.syncCategories([{ id: 'cat-1', name: '미용실' }, { name: '속눈썹' }], ['cat-1']),
      ).rejects.toThrow(new ConflictError('같은 이름의 업종이 있습니다.'));
    });
  });

  describe('remove', () => {
    it('행만 지운다', async () => {
      const { manager } = makeManager();

      await expect(manager.remove('tour-1')).resolves.toBeUndefined();
    });

    it('없는 매장이면 404 다', async () => {
      const { manager, setDeleteReturns } = makeManager();
      setDeleteReturns([]);

      await expect(manager.remove('tour-9')).rejects.toBeInstanceOf(NotFoundError);
    });
  });
});
