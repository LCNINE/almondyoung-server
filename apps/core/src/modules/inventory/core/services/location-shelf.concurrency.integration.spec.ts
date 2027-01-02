import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { makeDb } from '../../../fulfillment/services/__support__';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import {
  DATABASE_URL,
  describeIfDb,
  wiringFor,
} from '../../movement/services/__support__/movement-location-policy-fixtures';
import { ShelfDto } from '../dto/location-create.dto';

describeIfDb('같은 선반을 동시에 만들기 (두 PostgreSQL 연결)', () => {
  jest.setTimeout(120_000);

  let first: ReturnType<typeof makeDb>;
  let second: ReturnType<typeof makeDb>;

  beforeAll(() => {
    first = makeDb(DATABASE_URL!);
    second = makeDb(DATABASE_URL!);
  });

  afterAll(async () => {
    await first.sql.end();
    await second.sql.end();
  });

  const create = (tx: DbTx, warehouseId: string, code: string) =>
    wiringFor(tx).location.createShelf(warehouseId, { code }, tx);

  async function waitUntilBlocked(tx: DbTx, pid: number) {
    for (let attempt = 0; attempt <= 400; attempt += 1) {
      const [row] = await tx.execute<{ blocked: boolean }>(
        sql`SELECT cardinality(pg_blocking_pids(${pid})) > 0 AS blocked`,
      );

      if (row.blocked) return;

      await new Promise((resolve) => setTimeout(resolve, 5));
    }

    throw new Error('second creation did not wait for the first');
  }

  it.each([
    ['랙도 없으면 랙과 선반이', false],
    ['랙이 있으면 선반이', true],
  ])('%s 하나만 생기고 둘 다 같은 id 를 받는다', async (_label, withRack) => {
    const warehouseId = await first.db.transaction(async (tx) => {
      const [warehouse] = await tx
        .insert(wmsTables.warehouses)
        .values({ name: `shelf-create-${randomUUID()}` })
        .returning();
      await tx.insert(wmsTables.locationColumns).values({ warehouseId: warehouse.id, columnName: 'Z' });

      if (withRack) {
        await create(tx, warehouse.id, 'Z-02-01');
      }

      return warehouse.id;
    });
    let later: Promise<ShelfDto> | undefined;

    try {
      const [peer] = await second.sql<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
      const created = await first.db.transaction(async (tx) => {
        const shelf = await create(tx, warehouseId, 'Z-02-11');
        later = second.db.transaction((other) => create(other, warehouseId, 'z-2-11'));
        later.catch(() => undefined);
        await waitUntilBlocked(tx, peer.pid);

        return shelf;
      });

      expect(await later).toEqual(created);

      const shelves = await first.db
        .select({ id: wmsTables.locations.id, code: wmsTables.locations.code })
        .from(wmsTables.locations)
        .where(eq(wmsTables.locations.warehouseId, warehouseId));
      const racks = await first.db
        .select({ rackNumber: wmsTables.locationRacks.rackNumber })
        .from(wmsTables.locationRacks)
        .innerJoin(wmsTables.locationColumns, eq(wmsTables.locationColumns.id, wmsTables.locationRacks.columnId))
        .where(eq(wmsTables.locationColumns.warehouseId, warehouseId));

      expect(shelves.filter((shelf) => shelf.code === 'Z-02-11')).toEqual([created]);
      expect(racks).toEqual([{ rackNumber: 2 }]);
    } finally {
      await later?.catch(() => undefined);
      await first.db.transaction(async (tx) => {
        await tx.delete(wmsTables.locations).where(eq(wmsTables.locations.warehouseId, warehouseId));
        await tx.delete(wmsTables.warehouses).where(eq(wmsTables.warehouses.id, warehouseId));
      });
    }
  });
});
