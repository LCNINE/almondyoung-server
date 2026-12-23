import { randomUUID } from 'crypto';
import { Test } from '@nestjs/testing';
import { eq, inArray, sql } from 'drizzle-orm';
import { DbService } from '@app/db';
import { ConflictError } from '@app/shared';
import { DbTx, wmsSchema, wmsTables } from '../../schema/inventory.schema';
import { seedHolder } from '../../../fulfillment/services/__support__';
import { SkuCreationBusyError, SkuNameRepeatedError, SkuNameTakenError } from '../sku-catalog.errors';
import { SKU_CREATE_LOCK_WAIT_MS, SkuCatalogManager } from './sku-catalog.manager';
import { SkuCatalogReader } from './sku-catalog.reader';

const DATABASE_URL = process.env.DATABASE_URL;
const describeIfDb = DATABASE_URL ? describe : describe.skip;

class Rollback extends Error {}

describeIfDb('SkuCatalogManager × 같은 이름 거절 (DB integration)', () => {
  jest.setTimeout(120_000);

  let dbService: DbService<typeof wmsSchema>;
  let manager: SkuCatalogManager;

  beforeAll(async () => {
    dbService = new DbService({ connectionString: DATABASE_URL ?? '' }, wmsSchema);

    const moduleRef = await Test.createTestingModule({ providers: [SkuCatalogManager, SkuCatalogReader] })
      .useMocker((token) => (token === DbService ? dbService : {}))
      .compile();

    manager = moduleRef.get(SkuCatalogManager);
  });

  afterAll(async () => {
    await dbService.onApplicationShutdown();
  });

  async function inRollback(body: (tx: DbTx, holderId: string) => Promise<void>): Promise<void> {
    await expect(
      dbService.db.transaction(async (tx) => {
        const { holderId } = await seedHolder(tx);

        await body(tx, holderId);
        throw new Rollback();
      }),
    ).rejects.toThrow(Rollback);
  }

  async function takenBy(attempt: Promise<unknown>) {
    const error = await outcomeOf(attempt);

    expect(error).toBeInstanceOf(SkuNameTakenError);
    expect(error).toBeInstanceOf(ConflictError);

    return error instanceof SkuNameTakenError ? error : null;
  }

  function newSku(name: string, holderId: string) {
    return { name, holderId, stockType: 'infinite' as const };
  }

  it('같은 이름을 다시 만들면 이름과 이미 있는 재고를 알려 준다', async () => {
    await inRollback(async (tx, holderId) => {
      const name = `이름 ${randomUUID()}`;
      const first = await manager.create(newSku(name, holderId), tx);
      const error = await takenBy(manager.create(newSku(name, holderId), tx));

      expect(error?.message).toBe(`이미 같은 이름의 재고가 있어요: ${name}`);
      expect(error?.duplicates).toEqual([{ name, skuIds: [first.id] }]);
    });
  });

  it('이미 있던 중복은 전부 알려 준다', async () => {
    await inRollback(async (tx, holderId) => {
      const name = `이름 ${randomUUID()}`;
      const rows = await tx
        .insert(wmsTables.skus)
        .values([
          { name, holderId, code: `IT-A-${randomUUID()}` },
          { name, holderId, code: `IT-B-${randomUUID()}` },
        ])
        .returning();
      const error = await takenBy(manager.create(newSku(name, holderId), tx));

      expect(error?.duplicates).toEqual([{ name, skuIds: rows.map((row) => row.id) }]);
    });
  });

  it('지운 재고의 이름은 다시 쓸 수 있다', async () => {
    await inRollback(async (tx, holderId) => {
      const name = `이름 ${randomUUID()}`;
      const first = await manager.create(newSku(name, holderId), tx);

      await tx.update(wmsTables.skus).set({ isDeleted: true }).where(eq(wmsTables.skus.id, first.id));

      await expect(manager.create(newSku(name, holderId), tx)).resolves.toMatchObject({ name });
    });
  });

  it('앞뒤 공백과 자모 분해만 다르면 같은 이름이다', async () => {
    await inRollback(async (tx, holderId) => {
      const name = `누드핑크 ${randomUUID()}`;
      const stored = await manager.create(newSku(`\u3000 ${name.normalize('NFD')}\t\u00a0`, holderId), tx);

      for (const variant of [name, `  ${name}\n`, name.normalize('NFD')]) {
        const error = await takenBy(manager.create(newSku(variant, holderId), tx));

        expect(error?.duplicates[0].skuIds).toEqual([stored.id]);
      }
    });
  });

  it('대소문자와 가운데 공백이 다르면 다른 이름이다', async () => {
    await inRollback(async (tx, holderId) => {
      const tag = randomUUID();

      await manager.create(newSku(`Gel ${tag}`, holderId), tx);

      await expect(manager.create(newSku(`gel ${tag}`, holderId), tx)).resolves.toBeDefined();
      await expect(manager.create(newSku(`Gel  ${tag}`, holderId), tx)).resolves.toBeDefined();
    });
  });

  it('한꺼번에 확인할 이름 안에 같은 이름이 있으면 거절한다', async () => {
    await inRollback(async (tx) => {
      const name = `이름 ${randomUUID()}`;

      await expect(manager.reserveNames([{ name }, { name: ` ${name}` }], tx)).rejects.toBeInstanceOf(
        SkuNameRepeatedError,
      );
    });
  });

  it('동시에 만들면 하나만 만들어지고 나머지는 그 재고를 안내받는다', async () => {
    await withCommittedHolder(async (holderId) => {
      const name = `동시 ${randomUUID()}`;
      const held = signal<void>();
      const created = signal<string>();
      const waiting = signal<number>();

      const winner = outcomeOf(
        dbService.db.transaction(async (tx) => {
          const sku = await manager.create(newSku(name, holderId), tx);

          created.resolve(sku.id);
          await held.promise;
        }),
      );
      let loser: Promise<unknown> = Promise.resolve();

      try {
        const id = await Promise.race([created.promise, endedEarly(winner)]);

        loser = outcomeOf(
          dbService.db.transaction(async (tx) => {
            const [backend] = await tx.select({ pid: sql<number>`pg_backend_pid()` }).from(sql`(select 1) as one`);

            waiting.resolve(backend.pid);
            await manager.create(newSku(name, holderId), tx);
          }),
        );

        await waitForAdvisoryWait(await Promise.race([waiting.promise, endedEarly(loser)]));
        held.resolve();

        expect(await winner).toBeNull();
        expect(await loser).toBeInstanceOf(SkuNameTakenError);
        expect(await loser).toMatchObject({ duplicates: [{ name, skuIds: [id] }] });
        expect(
          await dbService.db
            .select({ id: wmsTables.skus.id })
            .from(wmsTables.skus)
            .where(eq(wmsTables.skus.name, name)),
        ).toEqual([{ id }]);
      } finally {
        held.resolve();
        await Promise.all([winner, loser]);
      }
    });
  });

  it('먼저 만드는 쪽이 오래 걸리면 기다리던 쪽은 아무것도 쓰지 않고 다시 할 수 있는 거절을 받는다', async () => {
    await withCommittedHolder(async (holderId) => {
      const names = [`동시 ${randomUUID()}`, `동시 ${randomUUID()}`];
      const held = signal<void>();
      const created = signal<string>();
      const winner = outcomeOf(
        dbService.db.transaction(async (tx) => {
          const sku = await manager.create(newSku(names[0], holderId), tx);

          created.resolve(sku.id);
          await held.promise;
        }),
      );

      try {
        await Promise.race([created.promise, endedEarly(winner)]);

        const startedAt = Date.now();
        const loser = await outcomeOf(
          dbService.db.transaction(async (tx) => {
            await tx.execute(sql`SELECT set_config('lock_timeout', '30s', true)`);
            await manager.create(newSku(names[1], holderId), tx);
          }),
        );

        expect(loser).toBeInstanceOf(SkuCreationBusyError);
        expect(Date.now() - startedAt).toBeLessThan(SKU_CREATE_LOCK_WAIT_MS + 3000);
        held.resolve();
        expect(await winner).toBeNull();
        expect(
          await dbService.db
            .select({ name: wmsTables.skus.name })
            .from(wmsTables.skus)
            .where(inArray(wmsTables.skus.name, names)),
        ).toEqual([{ name: names[0] }]);
        await expect(
          dbService.db.transaction((tx) => manager.create(newSku(names[1], holderId), tx)),
        ).resolves.toMatchObject({ name: names[1] });
      } finally {
        held.resolve();
        await winner;
      }
    });
  });

  it('잠금을 잡은 뒤에는 기다림 제한을 원래 값으로 돌린다', async () => {
    await inRollback(async (tx, holderId) => {
      await tx.execute(sql`SELECT set_config('lock_timeout', '30s', true)`);
      await manager.create(newSku(`이름 ${randomUUID()}`, holderId), tx);

      const [row] = await tx.execute<{ value: string }>(sql`SELECT current_setting('lock_timeout') AS value`);

      expect(row?.value).toBe('30s');
    });
  });

  it('같은 번호의 요청이 아직 끝나지 않았는데 다시 오면 기다렸다가 같은 재고를 돌려주고 두 번 만들지 않는다', async () => {
    await withCommittedHolder(async (holderId) => {
      const stock = { ...newSku(`동시 ${randomUUID()}`, holderId), id: randomUUID() };
      const held = signal<void>();
      const created = signal<string>();
      const waiting = signal<number>();
      const winner = outcomeOf(
        dbService.db.transaction(async (tx) => {
          const sku = await manager.createBare(stock, tx);

          created.resolve(sku.id);
          await held.promise;
        }),
      );
      let repeat: Promise<unknown> = Promise.resolve();

      try {
        await Promise.race([created.promise, endedEarly(winner)]);

        repeat = dbService.db.transaction(async (tx) => {
          const [backend] = await tx.select({ pid: sql<number>`pg_backend_pid()` }).from(sql`(select 1) as one`);

          waiting.resolve(backend.pid);

          return manager.createBare(stock, tx);
        });

        await waitForAdvisoryWait(await waiting.promise);
        held.resolve();

        expect(await winner).toBeNull();
        expect(await repeat).toMatchObject({ id: stock.id, name: stock.name });
        expect(
          await dbService.db
            .select({ id: wmsTables.skus.id })
            .from(wmsTables.skus)
            .where(eq(wmsTables.skus.name, stock.name)),
        ).toEqual([{ id: stock.id }]);
      } finally {
        held.resolve();
        await Promise.allSettled([winner, repeat]);
      }
    });
  });

  it('이름이 달라도 동시에 만들면 코드가 겹치지 않고 둘 다 만들어진다', async () => {
    await withCommittedHolder(async (holderId) => {
      const names = [`동시 ${randomUUID()}`, `동시 ${randomUUID()}`];
      const results = await Promise.allSettled(
        names.map((name) => dbService.db.transaction((tx) => manager.create(newSku(name, holderId), tx))),
      );
      const codes = results.map((result) => (result.status === 'fulfilled' ? result.value.code : null));

      expect(codes).not.toContain(null);
      expect(new Set(codes).size).toBe(2);
    });
  });

  async function withCommittedHolder(body: (holderId: string) => Promise<void>): Promise<void> {
    const { holderId } = await dbService.db.transaction((tx) => seedHolder(tx));

    try {
      await body(holderId);
    } finally {
      await dbService.db.transaction(async (tx) => {
        const ownSkus = tx
          .select({ id: wmsTables.skus.id })
          .from(wmsTables.skus)
          .where(eq(wmsTables.skus.holderId, holderId));

        await tx.delete(wmsTables.skuBarcodes).where(inArray(wmsTables.skuBarcodes.skuId, ownSkus));
        await tx.delete(wmsTables.skus).where(eq(wmsTables.skus.holderId, holderId));
        await tx.delete(wmsTables.holders).where(eq(wmsTables.holders.id, holderId));
      });
    }
  }

  function signal<T>() {
    let resolve: (value: T) => void = () => {};
    const promise = new Promise<T>((fulfil) => {
      resolve = fulfil;
    });

    return { promise, resolve };
  }

  function outcomeOf(attempt: Promise<unknown>): Promise<unknown> {
    return attempt.then(
      () => null,
      (reason: unknown) => reason,
    );
  }

  async function endedEarly(attempt: Promise<unknown>): Promise<never> {
    throw new Error(`transaction ended early: ${String(await attempt)}`);
  }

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
});
