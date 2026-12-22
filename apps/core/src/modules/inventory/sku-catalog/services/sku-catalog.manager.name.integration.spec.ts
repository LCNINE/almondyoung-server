import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { SkuNameRepeatedError, SkuNameTakenError } from '../sku-catalog.errors';
import { SkuCatalogManager } from './sku-catalog.manager';
import { SkuCatalogReader } from './sku-catalog.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('SkuCatalogManager × 같은 이름 거절 (DB integration)', () => {
  jest.setTimeout(120_000);

  let dbService: DbService<typeof wmsSchema>;
  let manager: SkuCatalogManager;
  let holderId: string;

  beforeAll(async () => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);

    const moduleRef = await Test.createTestingModule({ providers: [SkuCatalogManager, SkuCatalogReader] })
      .useMocker((token) => (token === DbService ? dbService : {}))
      .compile();

    manager = moduleRef.get(SkuCatalogManager);

    const [holder] = await dbService.db
      .insert(wmsTables.holders)
      .values({ name: `it-${randomUUID()}` })
      .returning();

    holderId = holder.id;
  });

  afterAll(async () => {
    await dbService.db.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holderId));
    await dbService.onApplicationShutdown();
  });

  async function inRollback(body: (tx: DbTx) => Promise<void>): Promise<void> {
    await expect(
      dbService.db.transaction(async (tx) => {
        await body(tx);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  async function takenBy(attempt: Promise<unknown>) {
    const error: unknown = await attempt.then(
      () => null,
      (reason: unknown) => reason,
    );

    expect(error).toBeInstanceOf(SkuNameTakenError);
    expect(error).toBeInstanceOf(ConflictError);

    return error instanceof SkuNameTakenError ? error : null;
  }

  function newSku(name: string) {
    return { name, holderId, stockType: 'infinite' as const };
  }

  it('같은 이름을 다시 만들면 이름과 이미 있는 재고를 알려 준다', async () => {
    await inRollback(async (tx) => {
      const name = `이름 ${randomUUID()}`;
      const first = await manager.create(newSku(name), tx);
      const error = await takenBy(manager.create(newSku(name), tx));

      expect(error?.message).toBe(`이미 같은 이름의 재고가 있어요: ${name}`);
      expect(error?.duplicates).toEqual([{ name, skuIds: [first.id] }]);
    });
  });

  it('이미 있던 중복은 전부 알려 준다', async () => {
    await inRollback(async (tx) => {
      const name = `이름 ${randomUUID()}`;
      const rows = await tx
        .insert(wmsTables.skus)
        .values([
          { name, holderId, code: `IT-A-${randomUUID()}` },
          { name, holderId, code: `IT-B-${randomUUID()}` },
        ])
        .returning();
      const error = await takenBy(manager.create(newSku(name), tx));

      expect(error?.duplicates).toEqual([{ name, skuIds: rows.map((row) => row.id) }]);
    });
  });

  it('지운 재고의 이름은 다시 쓸 수 있다', async () => {
    await inRollback(async (tx) => {
      const name = `이름 ${randomUUID()}`;
      const first = await manager.create(newSku(name), tx);

      await tx.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, first.id));

      await expect(manager.create(newSku(name), tx)).resolves.toMatchObject({ name });
    });
  });

  it('앞뒤 공백과 자모 분해만 다르면 같은 이름이다', async () => {
    await inRollback(async (tx) => {
      const name = `누드핑크 ${randomUUID()}`;
      const stored = await manager.create(newSku(`\u3000 ${name.normalize('NFD')}\t\u00a0`), tx);

      for (const variant of [name, `  ${name}\n`, name.normalize('NFD')]) {
        const error = await takenBy(manager.create(newSku(variant), tx));

        expect(error?.duplicates[0].skuIds).toEqual([stored.id]);
      }
    });
  });

  it('대소문자와 가운데 공백이 다르면 다른 이름이다', async () => {
    await inRollback(async (tx) => {
      const tag = randomUUID();

      await manager.create(newSku(`Gel ${tag}`), tx);

      await expect(manager.create(newSku(`gel ${tag}`), tx)).resolves.toBeDefined();
      await expect(manager.create(newSku(`Gel  ${tag}`), tx)).resolves.toBeDefined();
    });
  });

  it('한꺼번에 확인할 이름 안에 같은 이름이 있으면 거절한다', async () => {
    await inRollback(async (tx) => {
      const name = `이름 ${randomUUID()}`;

      await expect(manager.reserveNames([name, ` ${name}`], tx)).rejects.toBeInstanceOf(SkuNameRepeatedError);
    });
  });

  it('동시에 만들면 하나만 만들어지고 나머지는 그 재고를 안내받는다', async () => {
    const name = `동시 ${randomUUID()}`;
    let release = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let created: (id: string) => void = () => {};
    const firstId = new Promise<string>((resolve) => {
      created = resolve;
    });

    const winner = dbService.db.transaction(async (tx) => {
      const sku = await manager.create(newSku(name), tx);

      created(sku.id);
      await held;
    });

    try {
      const id = await Promise.race([
        firstId,
        winner.then(() => {
          throw new Error('winner finished early');
        }),
      ]);
      let loserPid: (pid: number) => void = () => {};
      const pidOfLoser = new Promise<number>((resolve) => {
        loserPid = resolve;
      });
      const loser = takenBy(
        dbService.db.transaction(async (tx) => {
          const [backend] = await tx.select({ pid: sql<number>`pg_backend_pid()` }).from(sql`(select 1) as one`);

          loserPid(backend.pid);
          await manager.create(newSku(name), tx);
        }),
      );

      await waitForAdvisoryWait(await pidOfLoser);
      release();
      await winner;

      expect((await loser)?.duplicates).toEqual([{ name, skuIds: [id] }]);
      expect(
        await dbService.db.select({ id: wmsTables.skus.id }).from(wmsTables.skus).where(eq(wmsTables.skus.name, name)),
      ).toEqual([{ id }]);
    } finally {
      release();
      await winner.catch(() => undefined);
      await removeByName(name);
    }
  });

  it('이름이 달라도 동시에 만들면 코드가 겹치지 않고 둘 다 만들어진다', async () => {
    const names = [`동시 ${randomUUID()}`, `동시 ${randomUUID()}`];

    try {
      const skus = await Promise.all(
        names.map((name) => dbService.db.transaction((tx) => manager.create(newSku(name), tx))),
      );

      expect(new Set(skus.map((sku) => sku.code)).size).toBe(2);
    } finally {
      await Promise.all(names.map(removeByName));
    }
  });

  async function waitForAdvisoryWait(pid: number): Promise<void> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const rows = await dbService.db
        .select({ pid: sql<number>`pid` })
        .from(sql`pg_locks`)
        .where(sql`pid = ${pid} and locktype = 'advisory' and not granted`);

      if (rows.length > 0) {
        return;
      }

      await new Promise((resolve) => setTimeout(resolve, 25));
    }

    throw new Error('second create did not wait for the first');
  }

  async function removeByName(name: string): Promise<void> {
    const rows = await dbService.db
      .select({ id: wmsTables.skus.id })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.name, name));
    const ids = rows.map((row) => row.id);

    if (ids.length === 0) {
      return;
    }

    await dbService.db.delete(wmsTables.skuBarcodes).where(inArray(wmsTables.skuBarcodes.skuId, ids));
    await dbService.db.delete(wmsTables.skus).where(inArray(wmsTables.skus.id, ids));
  }
});
