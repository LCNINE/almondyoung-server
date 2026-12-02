import { DbService } from '@app/db';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import type { AlmondTemplatePrintCheck, UgcServiceSchema } from '../../db/schema';
import type { CorePrintCatalogClient } from '../clients/core-print-catalog.client';
import { AlmondTemplateManager, parseAlmondTemplate } from './almond-template.manager';

const PRODUCT = 'A1B2C3D4-1111-4111-8111-111111111111';
const ADMIN = '22222222-2222-4222-8222-222222222222';
const SVG =
  '<?xml version=\'1.0\' encoding=\'utf-8\'?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect fill="#fff"/></svg>';

const design = (overrides: Record<string, unknown> = {}): Record<string, unknown> => ({
  version: 1,
  kind: 'pet',
  productId: PRODUCT,
  widthMm: 600,
  heightMm: 1800,
  title: '  시안 A  ',
  background: '#FFFFFF',
  front: [
    { type: 'rect', x: 20, y: 20, width: 100, height: 100, fill: '#00aa00' },
    { type: 'clipart', x: 130, y: 20, width: 100, height: 100, fill: '#111111' },
    { type: 'text', x: 0, y: 0, width: 50, height: 10, fill: '#00AA00' },
    { type: 'line', x: 0, y: 0, width: 50, height: 10, fill: 'red' },
  ],
  back: [],
  ...overrides,
});

const claimedMaster = jest.fn();
const core = { claimedMaster } as unknown as CorePrintCatalogClient;

describe('parseAlmondTemplate', () => {
  it('제목을 다듬고 색을 소문자로 중복 없이 도출하고 업종·용도 기본값을 채운다', () => {
    const record = parseAlmondTemplate(design(), SVG);

    expect(record).toMatchObject({
      productId: PRODUCT.toLowerCase(),
      widthMm: 600,
      heightMm: 1800,
      title: '시안 A',
      industry: '미용·뷰티',
      purpose: '이벤트·홍보',
      colors: ['#ffffff', '#00aa00', '#111111'],
    });
    expect(record.design).toMatchObject({ title: '시안 A', productId: PRODUCT.toLowerCase(), kind: 'pet' });
  });

  it('보낸 업종·용도는 그대로 쓴다', () => {
    const record = parseAlmondTemplate(design({ industry: '네일', purpose: '' }), SVG);
    expect(record).toMatchObject({ industry: '네일', purpose: '' });
  });

  it.each<[string, Record<string, unknown>]>([
    ['버전이 1 이 아니다', { version: 2 }],
    ['front 가 배열이 아니다', { front: {} }],
    ['back 이 없다', { back: undefined }],
    ['레이어가 객체가 아니다', { front: ['rect'] }],
    ['양면이 비었다', { front: [], back: [] }],
    ['한 면 레이어가 150 개를 넘는다', { front: Array.from({ length: 151 }, () => ({ type: 'rect' })) }],
    ['너비가 정수가 아니다', { widthMm: 90.5 }],
    ['높이가 35 미만이다', { heightMm: 34 }],
    ['너비가 문자열이다', { widthMm: '90' }],
    ['제목이 공백뿐이다', { title: '   ' }],
    ['제목이 없다', { title: undefined }],
    ['제목이 80자를 넘는다', { title: '가'.repeat(81) }],
    ['업종이 문자열이 아니다', { industry: null }],
    ['용도가 40자를 넘는다', { purpose: '가'.repeat(41) }],
    ['상품 ID 가 UUID 형식이 아니다', { productId: 'pet-banner' }],
  ])('%s 면 거부한다', (_, overrides) => {
    expect(() => parseAlmondTemplate(design(overrides), SVG)).toThrow(BadRequestError);
  });

  it('150 개 레이어는 받는다', () => {
    const front = Array.from({ length: 150 }, () => ({ type: 'rect', fill: '#000000' }));
    expect(parseAlmondTemplate(design({ front }), SVG).colors).toEqual(['#ffffff', '#000000']);
  });

  it.each([
    ['svg 로 시작하지 않는다', '<html><svg></svg></html>'],
    ['script 를 품었다', '<svg><script>alert(1)</script></svg>'],
    ['이벤트 핸들러 속성을 품었다', '<svg onload="alert(1)"></svg>'],
    ['대문자 이벤트 핸들러를 품었다', '<svg><rect ONCLICK="x"/></svg>'],
    ['상한을 넘는다', `<svg>${'a'.repeat(10 * 1024 * 1024)}</svg>`],
  ])('썸네일이 %s 면 거부한다', (_, svg) => {
    expect(() => parseAlmondTemplate(design(), svg)).toThrow(BadRequestError);
  });
});

describe('AlmondTemplateManager.upsert', () => {
  const explodingDb = {
    run: () => {
      throw new Error('검증 전에 DB 에 닿았다');
    },
  } as unknown as DbService<UgcServiceSchema>;

  it('검증에 실패하면 DB 에 닿지 않고 400 으로 거부한다', async () => {
    const manager = new AlmondTemplateManager(explodingDb, core);
    await expect(manager.upsert(design({ version: 0 }), SVG, 'published', ADMIN)).rejects.toThrow(BadRequestError);
  });

  const ID = '33333333-3333-4333-8333-333333333333';
  const uniqueViolation = Object.assign(new Error('duplicate key'), {
    code: '23505',
    constraint_name: 'almond_templates_product_size_title_unique',
  });

  function dbReturning(rows: unknown[] | Error) {
    const calls: { op: 'insert' | 'update'; values?: unknown; set?: unknown }[] = [];
    const returning = () => (rows instanceof Error ? Promise.reject(rows) : Promise.resolve(rows));
    const trx = {
      insert: () => ({
        values: (values: unknown) => {
          calls.push({ op: 'insert', values });
          return { returning };
        },
      }),
      update: () => ({
        set: (set: unknown) => {
          calls.push({ op: 'update', set });
          return { where: () => ({ returning }) };
        },
      }),
    };
    const db = {
      run: (work: (t: typeof trx) => Promise<unknown>) => work(trx),
    } as unknown as DbService<UgcServiceSchema>;
    return { db, calls };
  }

  it('id 가 없으면 새로 만든다', async () => {
    const { db, calls } = dbReturning([{ id: ID }]);
    await expect(new AlmondTemplateManager(db, core).upsert(design(), SVG, 'draft', ADMIN)).resolves.toEqual({
      id: ID,
    });
    expect(calls).toEqual([
      { op: 'insert', values: expect.objectContaining({ title: '시안 A', status: 'draft', createdBy: ADMIN }) },
    ]);
  });

  it('id 가 있으면 그 시안을 갱신하고 게시 상태는 건드리지 않는다', async () => {
    const { db, calls } = dbReturning([{ id: ID }]);
    await new AlmondTemplateManager(db, core).upsert(design(), SVG, 'draft', ADMIN, ID);
    expect(calls).toHaveLength(1);
    expect(calls[0].op).toBe('update');
    expect(calls[0].set).toMatchObject({ title: '시안 A', updatedBy: ADMIN });
    expect(calls[0].set).not.toHaveProperty('status');
  });

  it('편집기 검사 결과는 저장 시각과 함께 남기고, 검사 없이 저장하면 비운다', async () => {
    const { db, calls } = dbReturning([{ id: ID }]);
    const manager = new AlmondTemplateManager(db, core);
    await manager.upsert(design(), SVG, 'draft', ADMIN, ID, { issues: ['작은 글자'], warnings: [] });
    await manager.upsert(design(), SVG, 'draft', ADMIN, ID);

    const [checked, unchecked] = calls.map(
      (call) => (call.set as { printCheck: AlmondTemplatePrintCheck | null }).printCheck,
    );

    expect(checked).toMatchObject({ issues: ['작은 글자'], warnings: [] });
    expect(typeof checked?.checkedAt).toBe('string');
    expect(unchecked).toBeNull();
  });

  it('갱신은 보낸 productId 로 연결 상품을 바꾸지 않는다', async () => {
    const { db, calls } = dbReturning([{ id: ID }]);
    await new AlmondTemplateManager(db, core).upsert(design(), SVG, 'draft', ADMIN, ID);
    const set = calls[0].set as { productId: unknown; design: unknown };
    expect(typeof set.productId).not.toBe('string');
    expect(set.design).not.toEqual(expect.objectContaining({ productId: PRODUCT.toLowerCase() }));
  });

  it('없는 id 는 404', async () => {
    const { db } = dbReturning([]);
    await expect(new AlmondTemplateManager(db, core).upsert(design(), SVG, 'draft', ADMIN, ID)).rejects.toThrow(
      NotFoundError,
    );
  });

  it.each([undefined, ID])('같은 상품·크기·이름이 이미 있으면 덮어쓰지 않고 409 (id=%s)', async (id) => {
    const { db } = dbReturning(uniqueViolation);
    await expect(new AlmondTemplateManager(db, core).upsert(design(), SVG, 'draft', ADMIN, id)).rejects.toThrow(
      ConflictError,
    );
  });

  it('삭제는 행을 지우지 않고 지운 사람과 시각을 남긴다', async () => {
    const { db, calls } = dbReturning([{ id: ID }]);
    await new AlmondTemplateManager(db, core).remove(ID, ADMIN);
    expect(calls).toEqual([{ op: 'update', set: { deletedAt: expect.any(Date), deletedBy: ADMIN } }]);
  });

  it('없거나 이미 지운 시안을 지우면 404', async () => {
    const { db } = dbReturning([]);
    await expect(new AlmondTemplateManager(db, core).remove(ID, ADMIN)).rejects.toThrow(NotFoundError);
  });
  describe('linkProduct', () => {
    const NEW_PRODUCT = 'B1B2C3D4-2222-4222-8222-222222222222';
    const NEW_LOWER = NEW_PRODUCT.toLowerCase();

    function linkDb(current: Record<string, unknown> | undefined, uniqueError?: Error) {
      const sets: Record<string, unknown>[] = [];
      const trx = {
        select: () => ({ from: () => ({ where: () => ({ limit: () => Promise.resolve(current ? [current] : []) }) }) }),
        update: () => ({
          set: (set: Record<string, unknown>) => {
            sets.push(set);
            return {
              where: () => ({
                returning: () =>
                  uniqueError
                    ? Promise.reject(uniqueError)
                    : Promise.resolve([{ ...current, ...set, design: { productId: set.productId } }]),
              }),
            };
          },
        }),
      };
      // 모든 메서드를 덮어써 DB 를 쓰지 않는 가짜라 형 변환으로 채운다
      const db = {
        run: (work: (t: typeof trx) => Promise<unknown>) => work(trx),
      } as unknown as DbService<UgcServiceSchema>;
      return { db, sets };
    }

    const draft = {
      id: ID,
      productId: PRODUCT.toLowerCase(),
      status: 'draft',
      design: { title: 'A', productId: PRODUCT.toLowerCase() },
    };

    beforeEach(() => {
      claimedMaster.mockReset();
      claimedMaster.mockResolvedValue(NEW_LOWER);
    });

    it('core 가 이 템플릿으로 게시한 상품이 아니면 쓰지 않고 409', async () => {
      claimedMaster.mockResolvedValue('c1c2c3d4-3333-4333-8333-333333333333');
      const { db, sets } = linkDb(draft);

      await expect(new AlmondTemplateManager(db, core).linkProduct(ID, NEW_PRODUCT, ADMIN)).rejects.toThrow(
        ConflictError,
      );
      expect(claimedMaster).toHaveBeenCalledWith(ID);
      expect(sets).toHaveLength(0);
    });

    it('core 에 게시 기록이 없으면 409', async () => {
      claimedMaster.mockResolvedValue(null);
      const { db, sets } = linkDb(draft);

      await expect(new AlmondTemplateManager(db, core).linkProduct(ID, NEW_PRODUCT, ADMIN)).rejects.toThrow(
        ConflictError,
      );
      expect(sets).toHaveLength(0);
    });

    it('core 가 대문자로 돌려줘도 같은 상품으로 본다', async () => {
      claimedMaster.mockResolvedValue(NEW_PRODUCT);

      await expect(
        new AlmondTemplateManager(linkDb(draft).db, core).linkProduct(ID, NEW_PRODUCT, ADMIN),
      ).resolves.toMatchObject({ productId: NEW_LOWER });
    });

    it('한 번의 UPDATE 로 productId·status 를 바꾸고 design 은 SQL 로 키만 바꾼다', async () => {
      const { db, sets } = linkDb(draft);
      const row = await new AlmondTemplateManager(db, core).linkProduct(ID, NEW_PRODUCT, ADMIN);

      expect(row).toMatchObject({ productId: NEW_LOWER, status: 'published', updatedBy: ADMIN });
      expect(sets).toHaveLength(1);
      expect(sets[0]).toMatchObject({ productId: NEW_LOWER, status: 'published' });
      expect(sets[0].design).not.toEqual(draft.design);
    });

    it('같은 값으로 두 번 부르면 두 번째는 첫 결과를 그대로 돌려주고 쓰지 않는다', async () => {
      const first = linkDb(draft);
      const linked = await new AlmondTemplateManager(first.db, core).linkProduct(ID, NEW_PRODUCT, ADMIN);
      const second = linkDb(linked);
      const again = await new AlmondTemplateManager(second.db, core).linkProduct(ID, NEW_PRODUCT, ADMIN);

      expect(first.sets).toHaveLength(1);
      expect(second.sets).toHaveLength(0);
      expect(again).toBe(linked);
      expect(again).toMatchObject({ productId: NEW_LOWER, status: 'published' });
      expect(claimedMaster).toHaveBeenCalledTimes(1);
    });

    it('UUID 가 아니면 400, 없는 시안이면 404', async () => {
      await expect(new AlmondTemplateManager(linkDb(draft).db, core).linkProduct(ID, 'x', ADMIN)).rejects.toThrow(
        BadRequestError,
      );
      await expect(
        new AlmondTemplateManager(linkDb(undefined).db, core).linkProduct(ID, NEW_PRODUCT, ADMIN),
      ).rejects.toThrow(NotFoundError);
    });

    it('unique 충돌은 409', async () => {
      await expect(
        new AlmondTemplateManager(linkDb(draft, uniqueViolation).db, core).linkProduct(ID, NEW_PRODUCT, ADMIN),
      ).rejects.toThrow(ConflictError);
    });
  });
});
