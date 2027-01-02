import { DbService } from '@app/db';
import { BadRequestError, ConflictError } from '@app/shared';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { PgDialect } from 'drizzle-orm/pg-core';
import { wmsSchema } from '../../schema/inventory.schema';
import { SYSTEM_LOCATION_DEFAULTS, SYSTEM_LOCATION_ROLES } from '../constants/warehouse.constants';
import { LocationQueryDto } from '../dto/location-query.dto';
import { LocationService } from './location.service';

describe('LocationQueryDto', () => {
  it.each([
    ['true', true],
    ['false', false],
    [undefined, undefined],
  ])('parses isSystem=%s as %s', (raw, expected) => {
    const dto = plainToInstance(LocationQueryDto, { isSystem: raw });

    expect(validateSync(dto)).toHaveLength(0);
    expect(dto.isSystem).toBe(expected);
  });
});

describe('LocationService search filters', () => {
  it.each([true, false])('applies isSystem=%s to both items and total', async (isSystem) => {
    const captured: { items?: unknown; total?: unknown } = {};
    const itemBuilder: Record<string, jest.Mock> = {};
    itemBuilder.from = jest.fn(() => itemBuilder);
    itemBuilder.leftJoin = jest.fn(() => itemBuilder);
    itemBuilder.where = jest.fn((predicate: unknown) => {
      captured.items = predicate;
      return itemBuilder;
    });
    itemBuilder.orderBy = jest.fn(() => itemBuilder);
    itemBuilder.limit = jest.fn(() => itemBuilder);
    itemBuilder.offset = jest.fn().mockResolvedValue([
      {
        location: {
          id: 'location-1',
          code: 'A-01-01',
          displayName: 'A-01-01',
          isActive: true,
          isSystem,
        },
        rack: null,
        column: null,
      },
    ]);
    const totalBuilder: Record<string, jest.Mock> = {};
    totalBuilder.from = jest.fn(() => totalBuilder);
    totalBuilder.leftJoin = jest.fn(() => totalBuilder);
    totalBuilder.where = jest.fn((predicate: unknown) => {
      captured.total = predicate;
      return Promise.resolve([{ total: 1 }]);
    });
    const db = {
      select: jest.fn((selection: Record<string, unknown>) => ('total' in selection ? totalBuilder : itemBuilder)),
    };
    const service = new LocationService({ db } as unknown as DbService<typeof wmsSchema>);

    const result = await service.getLocations('warehouse-1', { isSystem });

    const dialect = new PgDialect();
    const itemsQuery = dialect.sqlToQuery(captured.items as never);
    const totalQuery = dialect.sqlToQuery(captured.total as never);
    expect(itemsQuery).toEqual(totalQuery);
    expect(itemsQuery.sql).toContain('"is_system" =');
    expect(itemsQuery.params).toContain(isSystem);
    expect(result.items).toHaveLength(1);
    expect(result.total).toBe(1);
  });
});

describe('LocationService system locations', () => {
  it('bootstraps all four required roles with conflict-safe inserts', async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const roles = Object.keys(SYSTEM_LOCATION_DEFAULTS);
    const locked = roles.map((role) => ({ id: `location-${role}`, isActive: true, systemRole: role }));
    const trx = {
      insert: jest.fn(() => ({
        values: jest.fn((value: Record<string, unknown>) => {
          inserted.push(value);
          return { onConflictDoNothing: jest.fn().mockResolvedValue(undefined) };
        }),
      })),
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() =>
            Object.assign(Promise.resolve([]), { orderBy: () => ({ for: () => Promise.resolve(locked) }) }),
          ),
        })),
      })),
    };
    const dbService = {
      db: trx,
      run: jest.fn((fn: (value: typeof trx) => unknown) => fn(trx)),
    } as unknown as DbService<typeof wmsSchema>;

    await new LocationService(dbService).ensureSystemLocations('warehouse-1');

    expect(inserted).toHaveLength(4);
    expect(inserted.map((row) => row.systemRole)).toEqual([
      SYSTEM_LOCATION_ROLES.INBOUND_DEFAULT,
      SYSTEM_LOCATION_ROLES.RETURN_DEFAULT,
      SYSTEM_LOCATION_ROLES.OUTBOUND_REWORK,
      SYSTEM_LOCATION_ROLES.TRANSIT_OUT,
    ]);
    expect(inserted[2]).toMatchObject({
      code: 'zone-outbound-rework',
      isSystem: true,
      isActive: true,
      locationType: 'zone',
    });
    // 운송중존이 없으면 창고간 이동의 선적이 IN_TRANSFER 를 매달 곳을 못 찾아
    // getSystemLocationByRole 에서 터진다 — 모든 창고에 있어야 한다.
    expect(inserted[3]).toMatchObject({
      code: 'zone-transit-out',
      isSystem: true,
      isActive: true,
      locationType: 'zone',
    });
  });

  it.each([
    ['모두 쓰고 있으면 배타 잠금을 잡지 않는다', true, 0],
    ['쓰지 않는 자리가 있으면 잠그고 되살린다', false, 1],
  ])('%s', async (_name, isActive, locks) => {
    const rows = Object.keys(SYSTEM_LOCATION_DEFAULTS).map((role, index) => ({
      id: `location-${role}`,
      isActive: index > 0 || isActive,
      systemRole: role,
    }));
    const lock = jest.fn(() => Promise.resolve(rows));
    const reactivated = jest.fn(() => Promise.resolve());
    const trx = {
      insert: () => ({ values: () => ({ onConflictDoNothing: () => Promise.resolve() }) }),
      select: () => ({
        from: () => ({
          where: () =>
            Object.assign(Promise.resolve(rows.filter((row) => row.isActive)), { orderBy: () => ({ for: lock }) }),
        }),
      }),
      update: () => ({ set: () => ({ where: reactivated }) }),
    };
    const dbService = { run: (fn: (tx: unknown) => unknown) => fn(trx) };

    await new LocationService(dbService as never).ensureSystemLocations('warehouse');

    expect(lock).toHaveBeenCalledTimes(locks);
    expect(reactivated).toHaveBeenCalledTimes(locks);
  });

  it.each([
    [{ displayName: 'renamed' }, 'renamed'],
    [{ isActive: false }, 'deactivated'],
    [{ systemRole: 'return_default' }, 'role cannot be changed'],
  ])('rejects protected system location mutation %j', async (dto, message) => {
    const existing = {
      id: 'location-1',
      warehouseId: 'warehouse-1',
      code: 'zone-outbound-rework',
      displayName: '출고 재작업존',
      locationType: 'zone',
      rackId: null,
      binIdentifier: null,
      isSystem: true,
      systemRole: 'outbound_rework',
      isActive: true,
    };
    const returning = jest.fn();
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({ where: jest.fn(() => ({ limit: jest.fn().mockResolvedValue([existing]) })) })),
      })),
      update: jest.fn(() => ({
        set: jest.fn(() => ({ where: jest.fn(() => ({ returning })) })),
      })),
    };
    const dbService = { db } as unknown as DbService<typeof wmsSchema>;
    const service = new LocationService(dbService);

    await expect(service.updateLocation(existing.id, dto as never)).rejects.toThrow(message);
    expect(db.update).not.toHaveBeenCalled();
  });

  it('rejects deletion of OUTBOUND_REWORK', async () => {
    const db = {
      select: jest.fn(() => ({
        from: jest.fn(() => ({
          where: jest.fn(() => ({
            limit: jest.fn().mockResolvedValue([{ id: 'location-1', isSystem: true, systemRole: 'outbound_rework' }]),
          })),
        })),
      })),
      delete: jest.fn(),
    };
    const service = new LocationService({ db } as unknown as DbService<typeof wmsSchema>);

    await expect(service.deleteLocation('location-1')).rejects.toThrow('System location cannot be deleted');
    expect(db.delete).not.toHaveBeenCalled();
  });
});

describe('LocationService.createShelf', () => {
  const SHELF = { id: 'shelf', code: 'Z-02-11', isActive: true, isSystem: false };

  function build(selects: unknown[][], inserts: unknown[][] = []) {
    const inserted: Record<string, unknown>[] = [];
    const nextSelect = () => Promise.resolve(selects.shift() ?? []);
    const query = { innerJoin: () => query, where: () => ({ limit: nextSelect, orderBy: nextSelect }) };
    const trx = {
      select: jest.fn(() => ({ from: () => query })),
      insert: jest.fn(() => ({
        values: (value: Record<string, unknown>) => {
          inserted.push(value);

          return { onConflictDoNothing: () => ({ returning: () => Promise.resolve(inserts.shift() ?? []) }) };
        },
      })),
    };
    const dbService = { run: (fn: (value: typeof trx) => unknown) => fn(trx) } as unknown as DbService<
      typeof wmsSchema
    >;

    return { service: new LocationService(dbService), trx, inserted };
  }

  it.each(['Z', 'Z-02', 'Z0211', 'O21-30-', 'M-07-꼭대기', 'Z-00-01', 'Z-01-00', 'Z-01-005'])(
    '선반 번호로 못 읽는 %s 는 거절한다',
    async (code) => {
      const { service, trx } = build([]);

      await expect(service.createShelf('warehouse', { code })).rejects.toEqual(
        new BadRequestError('선반 번호는 A-01-02처럼 적어 주세요'),
      );
      expect(trx.insert).not.toHaveBeenCalled();
    },
  );

  it('없는 열은 만들지 않는다', async () => {
    const { service, trx } = build([[], [], []]);

    await expect(service.createShelf('warehouse', { code: 'q-01-02' })).rejects.toEqual(
      new BadRequestError('Q열이 없어요. 번호를 다시 확인해 주세요'),
    );
    expect(trx.insert).not.toHaveBeenCalled();
  });

  it('랙이 없으면 그 칸 하나만 가진 랙을 함께 만든다', async () => {
    const { service, inserted } = build([[], [], [{ id: 'column' }], []], [[{ id: 'rack' }], [SHELF]]);

    await expect(service.createShelf('warehouse', { code: ' z-2-11 ' })).resolves.toEqual({
      id: 'shelf',
      code: 'Z-02-11',
    });
    expect(inserted).toEqual([
      { columnId: 'column', rackNumber: 2, defaultBinStart: 11, defaultBinEnd: 11, autoGenerateBins: false },
      {
        warehouseId: 'warehouse',
        code: 'Z-02-11',
        locationType: 'standard',
        rackId: 'rack',
        binIdentifier: '11',
        displayName: 'Z-02-11',
        isActive: true,
      },
    ]);
  });

  it.each(['Z-02-11', 'Z-00-01', 'Z-01-005'])('이미 있는 선반 %s 는 그대로 돌려준다', async (code) => {
    const { service, trx } = build([[{ ...SHELF, code }]]);

    await expect(service.createShelf('warehouse', { code })).resolves.toEqual({ id: 'shelf', code });
    expect(trx.insert).not.toHaveBeenCalled();
  });

  it.each(['5', '005'])('같은 칸이 %s 로 이미 있으면 그 선반을 돌려준다', async (binIdentifier) => {
    const other = { ...SHELF, id: 'other', code: 'Z-02-06', binIdentifier: '06' };
    const same = { ...SHELF, id: 'same', code: `Z-02-${binIdentifier}`, binIdentifier };
    const { service, trx } = build([[], [other, same]]);

    await expect(service.createShelf('warehouse', { code: 'Z-02-05' })).resolves.toEqual({
      id: 'same',
      code: `Z-02-${binIdentifier}`,
    });
    expect(trx.insert).not.toHaveBeenCalled();
  });

  it('같은 칸이 다른 자릿수로 중지돼 있으면 409', async () => {
    const { service, trx } = build([[], [{ ...SHELF, code: 'Z-02-5', binIdentifier: '5', isActive: false }]]);

    await expect(service.createShelf('warehouse', { code: 'Z-02-05' })).rejects.toEqual(
      new ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요'),
    );
    expect(trx.insert).not.toHaveBeenCalled();
  });

  it('겹쳐서 못 만들고 다시 읽어도 없으면 다시 시도하라고 한다', async () => {
    const { service } = build([[], [], [{ id: 'column' }], [{ id: 'rack' }], []], [[]]);

    await expect(service.createShelf('warehouse', { code: 'Z-02-11' })).rejects.toBeInstanceOf(ConflictError);
  });

  it.each([{ isActive: false }, { isSystem: true }])('쓰지 않는 자리 %j 는 409', async (extra) => {
    const { service } = build([[{ ...SHELF, ...extra }]]);

    await expect(service.createShelf('warehouse', { code: 'Z-02-11' })).rejects.toEqual(
      new ConflictError('쓰지 않는 선반이에요. 로케이션 관리에서 확인해 주세요'),
    );
  });

  it('동시에 만들면 먼저 만들어진 랙과 선반을 쓴다', async () => {
    const { service, inserted } = build([[], [], [{ id: 'column' }], [], [{ id: 'their-rack' }], [SHELF]], [[], []]);

    await expect(service.createShelf('warehouse', { code: 'Z-02-11' })).resolves.toEqual({
      id: 'shelf',
      code: 'Z-02-11',
    });
    expect(inserted[1]).toMatchObject({ rackId: 'their-rack' });
  });
});
