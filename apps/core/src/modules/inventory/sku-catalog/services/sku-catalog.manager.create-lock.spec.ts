import { PgDialect } from 'drizzle-orm/pg-core';
import { SQL } from 'drizzle-orm';
import { ConflictError } from '@app/shared';
import { wmsTables } from '../../schema/inventory.schema';
import { SkuCreationBusyError } from '../sku-catalog.errors';
import { SKU_CREATE_LOCK_WAIT_MS, SkuCatalogManager } from './sku-catalog.manager';

const dialect = new PgDialect();
const HOLDER = '11111111-1111-4111-8111-111111111111';

class LockTimeout extends Error {
  readonly code = '55P03';
}

function setup(lock: 'granted' | 'busy' | 'broken') {
  const statements: Array<{ text: string; params: unknown[]; inSavepoint: boolean }> = [];
  const writes: unknown[] = [];
  const run = (inSavepoint: boolean) => async (statement: SQL) => {
    const { sql: text, params } = dialect.sqlToQuery(statement);

    statements.push({ text, params, inSavepoint });

    if (text.includes('pg_advisory_xact_lock') && lock === 'busy') {
      throw new Error('Failed query', { cause: new LockTimeout('canceling statement due to lock timeout') });
    }

    if (text.includes('pg_advisory_xact_lock') && lock === 'broken') {
      throw new Error('connection lost');
    }

    return text.includes('current_setting') ? [{ value: '30s' }] : [];
  };
  const reading = () => {
    const query = {
      from: () => query,
      where: () => query,
      orderBy: () => Object.assign(Promise.resolve([]), { limit: async () => [], for: async () => [] }),
      limit: async () => [],
    };

    return query;
  };
  const tx = {
    execute: run(false),
    transaction: async (body: (savepoint: { execute: ReturnType<typeof run> }) => Promise<void>) =>
      body({ execute: run(true) }),
    select: reading,
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        writes.push(table);

        return Object.assign(Promise.resolve(undefined), {
          returning: async () =>
            table === wmsTables.skus ? [{ id: 'sku-1', name: '새 재고', code: 'P00001', values }] : [],
        });
      },
    }),
  };
  const reader = { getById: jest.fn(async (id: string) => ({ id })) };
  const manager: SkuCatalogManager = Reflect.construct(SkuCatalogManager, [
    { run: (fn: (trx: unknown) => unknown, outer?: unknown) => fn(outer ?? tx) },
    reader,
    { recalculateAndPublishForSku: jest.fn() },
  ]);

  return { manager, statements, writes, reader };
}

const newSku = { name: '새 재고', holderId: HOLDER, stockType: 'infinite' as const };

describe('재고 만들기 공용 잠금 기다리기', () => {
  it('정해진 시간까지만 기다리고, 잡으면 기다림 제한을 원래 값으로 돌린다', async () => {
    const { manager, statements, writes } = setup('granted');

    await expect(manager.createBare(newSku)).resolves.toEqual({ id: 'sku-1', name: '새 재고', code: 'P00001' });
    expect(statements.map(({ text, params, inSavepoint }) => ({ text, params, inSavepoint }))).toEqual([
      { text: "SELECT current_setting('lock_timeout') AS value", params: [], inSavepoint: false },
      {
        text: "SELECT set_config('lock_timeout', $1, true)",
        params: [String(SKU_CREATE_LOCK_WAIT_MS)],
        inSavepoint: true,
      },
      { text: "SELECT pg_advisory_xact_lock(hashtext('sku-catalog:create'))", params: [], inSavepoint: true },
      { text: "SELECT set_config('lock_timeout', $1, true)", params: ['30s'], inSavepoint: false },
    ]);
    expect(writes).toContain(wmsTables.skus);
  });

  it('기다림은 관리자 화면과 물류앱의 요청 제한보다 짧다', () => {
    expect(SKU_CREATE_LOCK_WAIT_MS).toBeLessThanOrEqual(5000);
  });

  it.each([
    ['한 개 만들기', (manager: SkuCatalogManager) => manager.create(newSku)],
    ['연결할 재고 만들기', (manager: SkuCatalogManager) => manager.createBare(newSku)],
  ])('%s: 제때 못 잡으면 아무것도 쓰지 않고 다시 할 수 있는 거절을 준다', async (_name, attempt) => {
    const { manager, writes, reader } = setup('busy');
    const result = attempt(manager);

    await expect(result).rejects.toBeInstanceOf(SkuCreationBusyError);
    await expect(result).rejects.toBeInstanceOf(ConflictError);
    await expect(result).rejects.toMatchObject({
      message: '다른 재고를 만드는 중이라 이번에는 만들지 않았어요. 잠시 뒤 다시 눌러 주세요.',
    });
    expect(new SkuCreationBusyError().getErrorCode()).toBe('SKU_CREATION_BUSY');
    expect(new SkuCreationBusyError().getHttpStatus()).toBe(409);
    expect(writes).toEqual([]);
    expect(reader.getById).not.toHaveBeenCalled();
  });

  it('기다림 초과가 아닌 오류는 그대로 올린다', async () => {
    const { manager, writes } = setup('broken');

    await expect(manager.createBare(newSku)).rejects.toThrow('connection lost');
    expect(writes).toEqual([]);
  });

  it('만든 뒤의 전체 조회는 트랜잭션 밖에서 한다', async () => {
    const { manager, reader } = setup('granted');

    await manager.create(newSku);

    expect(reader.getById).toHaveBeenCalledWith('sku-1', undefined);
  });
});
