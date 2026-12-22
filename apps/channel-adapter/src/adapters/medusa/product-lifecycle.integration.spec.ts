import { randomUUID } from 'crypto';
import { eq, sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
// eslint-disable-next-line @typescript-eslint/no-require-imports -- postgres publishes export =.
import postgres = require('postgres');
import { channelAdapterSchema, inboxEvents, pimMedusaMappings } from '../../schema';
import type { PimProductSnapshot } from '../../types';
import { CategoryEnsureMemoService } from './category-ensure-memo.service';
import { InboxWorkerService } from './inbox-worker.service';
import { PimMedusaMappingRepository } from './pim-medusa-mapping.repository';
import { PimMedusaSyncService } from './pim-medusa-sync.service';

const DATABASE_URL = process.env.DATABASE_URL;
if (process.env.REQUIRE_PRODUCT_LIFECYCLE_DB === '1' && !DATABASE_URL) {
  throw new Error('DATABASE_URL is required for the product lifecycle integration suite.');
}
const describeIfDb = DATABASE_URL ? describe : describe.skip;

function latch() {
  let release!: () => void;
  const promise = new Promise<void>((resolve) => {
    release = resolve;
  });

  return { promise, release };
}

describeIfDb('Medusa product lifecycle Inbox (PostgreSQL)', () => {
  const schemaName = `product_lifecycle_${randomUUID().replaceAll('-', '')}`;
  const clients: postgres.Sql[] = [];
  const occurredAt = new Date('2026-06-07T00:00:00.000Z');
  const dbFor = (client: postgres.Sql) => drizzle(client, { schema: channelAdapterSchema });
  let admin: postgres.Sql;
  let db: ReturnType<typeof dbFor>;
  let dbA: ReturnType<typeof dbFor>;
  let dbB: ReturnType<typeof dbFor>;

  beforeAll(async () => {
    function connect(max: number) {
      const client = postgres(DATABASE_URL as string, {
        max,
        prepare: false,
        connection: { search_path: schemaName },
        onnotice: () => undefined,
      });
      clients.push(client);

      return client;
    }

    admin = connect(1);
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`);
    await admin.unsafe('CREATE TABLE inbox_events (LIKE public.inbox_events INCLUDING ALL)');
    await admin.unsafe('CREATE TABLE pim_medusa_mappings (LIKE public.pim_medusa_mappings INCLUDING ALL)');

    const clientA = connect(2);
    const clientB = connect(2);
    const [[a], [b]] = await Promise.all([
      clientA`select pg_backend_pid() as pid`,
      clientB`select pg_backend_pid() as pid`,
    ]);
    expect(a.pid).not.toBe(b.pid);

    db = dbFor(admin);
    dbA = dbFor(clientA);
    dbB = dbFor(clientB);
  });

  beforeEach(async () => {
    await db.delete(inboxEvents);
    await db.delete(pimMedusaMappings);
  });

  afterAll(async () => {
    try {
      await admin?.unsafe(`DROP SCHEMA "${schemaName}" CASCADE`);
    } finally {
      await Promise.all(clients.map((client) => client.end({ timeout: 2 })));
    }
  });

  function createWorker(workerDb: typeof db, config: Record<string, number> = {}) {
    const medusa = {
      findProductByHandle: jest.fn().mockResolvedValue(null),
      setProductToDraft: jest.fn().mockResolvedValue(undefined),
      ensureProductType: jest.fn().mockResolvedValue('ptype_1'),
      getDefaultSalesChannel: jest.fn().mockResolvedValue('sc_1'),
      getShippingProfileIdForGroup: jest.fn().mockResolvedValue('ship_1'),
      upsertProduct: jest.fn().mockResolvedValue({
        product: { id: 'prod_retained', variants: [] },
        action: 'updated',
      }),
    };
    const mappingRepo = new PimMedusaMappingRepository({ db: workerDb } as never);
    const sync = new PimMedusaSyncService(
      medusa as never,
      mappingRepo,
      { revalidateProduct: jest.fn() } as never,
      { enqueue: jest.fn() } as never,
      new CategoryEnsureMemoService({ get: () => undefined } as never),
    );
    const active = jest.spyOn(sync, 'handleActiveVersionChanged').mockResolvedValue(undefined);
    const deleted = jest.spyOn(sync, 'handleProductMasterDeleted');
    const worker = new InboxWorkerService(
      { db: workerDb } as never,
      sync,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      undefined as never,
      { get: (key: string) => config[key] } as never,
      { runWithChain: (_chain: string, _event: string, fn: () => unknown) => fn() } as never,
    );

    return { worker, active, deleted, medusa, mappingRepo };
  }

  async function seed(
    masterId: string,
    event: 'published' | 'rollback' | 'unpublished' | 'deleted',
    offset: number,
    fields: Partial<typeof inboxEvents.$inferInsert> = {},
  ) {
    const eventTime = new Date(occurredAt.getTime() + offset);
    const [row] = await db
      .insert(inboxEvents)
      .values({
        eventType: event === 'deleted' ? 'ProductMasterDeleted' : 'ProductMasterActiveVersionChanged',
        aggregateType: 'ProductMaster',
        aggregateId: masterId,
        partitionKey: masterId,
        payload:
          event === 'deleted'
            ? { masterId, deletedAt: eventTime.toISOString() }
            : { masterId, changeReason: event, changedAt: eventTime.toISOString() },
        eventOccurredAt: eventTime,
        createdAt: eventTime,
        nextAttemptAt: eventTime,
        ...fields,
      })
      .returning({ id: inboxEvents.id });

    return row.id;
  }

  async function claim(worker: InboxWorkerService, id: string) {
    const event = await worker['claimNextInboxEvent']();
    expect(event?.id).toBe(id);

    return event!;
  }

  async function loadEvent(id: string) {
    const [event] = await db.select().from(inboxEvents).where(eq(inboxEvents.id, id));

    return event;
  }

  async function makeDue(id: string) {
    await db.update(inboxEvents).set({ nextAttemptAt: occurredAt }).where(eq(inboxEvents.id, id));
  }

  it('defers a same-master delete without spending an attempt and lets another master run', async () => {
    const a = createWorker(dbA);
    const b = createWorker(dbB);
    const masterId = randomUUID();
    const entered = latch();
    const finish = latch();
    a.active.mockImplementation(async () => {
      entered.release();
      await finish.promise;
    });

    const publishId = await seed(masterId, 'published', 0);
    const publishing = a.worker['processInboxEvent'](await claim(a.worker, publishId));
    await entered.promise;

    try {
      const deleteId = await seed(masterId, 'deleted', 1);
      await b.worker['processInboxEvent'](await claim(b.worker, deleteId));

      expect(b.deleted).not.toHaveBeenCalled();
      const deferred = await loadEvent(deleteId);
      expect(deferred).toMatchObject({ status: 'pending', attempts: 0, errorMessage: null });
      expect(deferred.nextAttemptAt!.getTime()).toBeGreaterThan(Date.now());

      const otherId = await seed(randomUUID(), 'rollback', 2);
      await b.worker['processInboxEvent'](await claim(b.worker, otherId));
      expect(b.active).toHaveBeenCalledTimes(1);
      expect(await loadEvent(otherId)).toMatchObject({ status: 'published' });

      finish.release();
      await publishing;
      b.medusa.findProductByHandle.mockResolvedValue({ id: 'prod_created' });
      await makeDue(deleteId);
      await b.worker['processInboxEvent'](await claim(b.worker, deleteId));
      expect(b.medusa.setProductToDraft).toHaveBeenCalledWith('prod_created');
      expect(await b.mappingRepo.findByPimMasterId(masterId)).toMatchObject({ medusaProductId: 'prod_created' });
    } finally {
      finish.release();
      await publishing;
    }
  });
  it('checks for newer events only after acquiring the product lock and orders by occurrence', async () => {
    const { worker, active } = createWorker(dbB);
    const masterId = randomUUID();
    const older = await seed(masterId, 'published', 0, { createdAt: new Date(occurredAt.getTime() + 10) });
    await seed(masterId, 'deleted', 1, { status: 'published' });

    await dbA.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`product-lifecycle:${masterId}`}, 0))`);
      await worker['processInboxEvent'](await claim(worker, older));
      expect(await loadEvent(older)).toMatchObject({ status: 'pending', attempts: 0 });
    });

    await makeDue(older);
    await worker['processInboxEvent'](await claim(worker, older));
    expect(active).not.toHaveBeenCalled();
    expect(await loadEvent(older)).toMatchObject({
      status: 'published',
      errorMessage: expect.stringContaining('Superseded'),
    });
  });

  it('reuses the retained Medusa product when republishing and rolling back to the same version', async () => {
    const { worker, active, medusa, mappingRepo } = createWorker(dbA);
    active.mockRestore();
    const masterId = randomUUID();
    const versionId = randomUUID();
    const snapshot: PimProductSnapshot = {
      masterId,
      versionId,
      version: 1,
      name: 'Retained product',
      status: 'active',
      variants: [{ id: randomUUID(), isDefault: true, status: 'active', basePrice: 10000 }],
    };

    await db.insert(pimMedusaMappings).values({ pimMasterId: masterId, medusaProductId: 'prod_retained' });
    const deletion = await seed(masterId, 'deleted', 0);
    await worker['processInboxEvent'](await claim(worker, deletion));
    expect(medusa.setProductToDraft).toHaveBeenCalledWith('prod_retained');

    for (const [event, offset] of [
      ['published', 1],
      ['rollback', 2],
    ] as const) {
      const id = await seed(masterId, event, offset, {
        payload: { masterId, versionId, snapshot, changeReason: event },
      });
      await worker['processInboxEvent'](await claim(worker, id));
      expect(await loadEvent(id)).toMatchObject({ status: 'published', errorMessage: null });
    }

    expect(medusa.upsertProduct.mock.calls).toEqual([
      [expect.objectContaining({ status: 'published', handle: masterId }), 'prod_retained'],
      [expect.objectContaining({ status: 'published', handle: masterId }), 'prod_retained'],
    ]);
    expect(await mappingRepo.findByPimMasterId(masterId)).toMatchObject({
      medusaProductId: 'prod_retained',
      pimVersionId: versionId,
    });
  });

  it('keeps the lock after handler timeout and does not publish when the abandoned work settles', async () => {
    const a = createWorker(dbA, { INBOX_HANDLER_TIMEOUT_MS: 200, INBOX_PROCESSING_LEASE_MS: 100 });
    const b = createWorker(dbB);
    const masterId = randomUUID();
    const id = await seed(masterId, 'published', 0);
    const entered = latch();
    const finish = latch();
    a.active.mockImplementation(async () => {
      entered.release();
      await finish.promise;
    });

    const processing = a.worker['processInboxEvent'](await claim(a.worker, id));
    try {
      await entered.promise;
      await processing;
      expect(await loadEvent(id)).toMatchObject({
        status: 'pending',
        attempts: 1,
        errorMessage: expect.stringContaining('timed out'),
      });

      await makeDue(id);
      await b.worker['processInboxEvent'](await claim(b.worker, id));
      expect(b.active).not.toHaveBeenCalled();
      expect(await loadEvent(id)).toMatchObject({ status: 'pending', attempts: 1 });
    } finally {
      finish.release();
      await dbB.transaction((tx) =>
        tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`product-lifecycle:${masterId}`}, 0))`),
      );
    }

    expect(await loadEvent(id)).toMatchObject({ status: 'pending', attempts: 1 });
    await makeDue(id);
    await b.worker['processInboxEvent'](await claim(b.worker, id));
    expect(b.active).toHaveBeenCalledTimes(1);
    expect(await loadEvent(id)).toMatchObject({ status: 'published', attempts: 2 });
  });

  it.each(['success', 'failure'] as const)(
    'does not write a stale %s after an expired processing lease was reclaimed',
    async (outcome) => {
      const a = createWorker(dbA);
      const b = createWorker(dbB);
      const id = await seed(randomUUID(), 'published', 0);
      const entered = latch();
      const finish = latch();
      a.active.mockImplementation(async () => {
        entered.release();
        await finish.promise;
        if (outcome === 'failure') throw new Error('abandoned Medusa request failed late');
      });

      const processing = a.worker['processInboxEvent'](await claim(a.worker, id));
      try {
        await entered.promise;
        await makeDue(id);
        const reclaimed = await claim(b.worker, id);
        finish.release();
        await processing;

        expect(await loadEvent(id)).toMatchObject({ status: 'processing', attempts: 2, publishedAt: null });
        await b.worker['processInboxEvent'](reclaimed);
        expect(b.active).toHaveBeenCalledTimes(1);
        expect(await loadEvent(id)).toMatchObject({ status: 'published', attempts: 2 });
      } finally {
        finish.release();
        await processing;
      }
    },
  );

  it('rejects a stale claim even when contention returned its attempt number to the next owner', async () => {
    const a = createWorker(dbA);
    const b = createWorker(dbB);
    const masterId = randomUUID();
    const id = await seed(masterId, 'published', 0, { metadata: { messageId: 'message-1', origin: 'bulk_import' } });
    const stale = await claim(a.worker, id);

    await dbB.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`product-lifecycle:${masterId}`}, 0))`);
      await a.worker['processInboxEvent'](stale);
    });

    await makeDue(id);
    const current = await claim(b.worker, id);
    expect(stale.attempts).toBe(current.attempts);
    await a.worker['processInboxEvent'](stale);

    expect(a.active).not.toHaveBeenCalled();
    expect(await loadEvent(id)).toMatchObject({
      status: 'processing',
      metadata: { messageId: 'message-1', origin: 'bulk_import' },
    });
    await b.worker['processInboxEvent'](current);
    expect(b.active).toHaveBeenCalledTimes(1);
  });

  it.each(['failed', 'expired', 'legacy pending'] as const)(
    'retries an absent handle after superseding a publish attempt (%s)',
    async (prior) => {
      const a = createWorker(dbA);
      const b = createWorker(dbB);
      const masterId = randomUUID();
      const older = await seed(
        masterId,
        'published',
        0,
        prior === 'legacy pending' ? { attempts: 1, errorMessage: 'Medusa handler timed out', metadata: null } : {},
      );

      if (prior !== 'legacy pending') {
        const firstClaim = await claim(a.worker, older);
        if (prior === 'failed') {
          a.active.mockRejectedValueOnce(new Error('Medusa did not return a create result'));
          await a.worker['processInboxEvent'](firstClaim);
        }
      }

      const deletion = await seed(masterId, 'deleted', 1, { attempts: 5 });
      await makeDue(older);
      await b.worker['processInboxEvent'](await claim(b.worker, older));
      expect(await loadEvent(older)).toMatchObject({
        status: 'published',
        errorMessage: expect.stringContaining('Superseded'),
      });

      await b.worker['processInboxEvent'](await claim(b.worker, deletion));
      expect(b.medusa.findProductByHandle).toHaveBeenCalledWith(masterId, { requireProductList: true });
      expect(await loadEvent(deletion)).toMatchObject({
        status: 'pending',
        attempts: 6,
        errorMessage: expect.stringContaining('Medusa product'),
      });

      await makeDue(deletion);
      b.medusa.findProductByHandle.mockResolvedValue({ id: 'prod_late' });
      await b.worker['processInboxEvent'](await claim(b.worker, deletion));
      expect(b.medusa.setProductToDraft).toHaveBeenCalledWith('prod_late');
      expect(await loadEvent(deletion)).toMatchObject({ status: 'published', attempts: 7 });
    },
  );

  it('treats a missing product as resolved when the prior publish never ran', async () => {
    const { worker, active, medusa } = createWorker(dbA);
    const masterId = randomUUID();
    const older = await seed(masterId, 'published', 0);
    const deletion = await seed(masterId, 'deleted', 1);
    await worker['processInboxEvent'](await claim(worker, older));
    await worker['processInboxEvent'](await claim(worker, deletion));

    expect(active).not.toHaveBeenCalled();
    expect(medusa.setProductToDraft).not.toHaveBeenCalled();
    expect(await loadEvent(deletion)).toMatchObject({ status: 'published', attempts: 1 });
  });

  it('retries an unpublished event after draft succeeds and the mapping write fails, preserving existing fields', async () => {
    const { worker, active, medusa, mappingRepo } = createWorker(dbA);
    active.mockRestore();
    const masterId = randomUUID();
    const versionInfo = {
      pimVersionId: randomUUID(),
      pimVersion: 3,
      syncedPriceListIds: ['plist_1'],
      syncStatus: 'failed',
      syncErrorCount: 2,
      lastSyncError: 'price sync failed',
    };

    await db.insert(pimMedusaMappings).values({ pimMasterId: masterId, ...versionInfo });
    medusa.findProductByHandle.mockResolvedValue({ id: 'prod_repair' });
    const id = await seed(masterId, 'unpublished', 0);

    await db.execute(sql`alter table pim_medusa_mappings add check (medusa_product_id <> 'prod_repair')`);
    try {
      await worker['processInboxEvent'](await claim(worker, id));

      expect(medusa.setProductToDraft).toHaveBeenCalledWith('prod_repair');
      expect(await loadEvent(id)).toMatchObject({ status: 'pending', attempts: 1 });
      expect(await mappingRepo.findByPimMasterId(masterId)).toMatchObject({ medusaProductId: null, ...versionInfo });
    } finally {
      await db.execute(
        sql`alter table pim_medusa_mappings drop constraint pim_medusa_mappings_medusa_product_id_check`,
      );
    }

    await makeDue(id);
    await worker['processInboxEvent'](await claim(worker, id));
    expect(medusa.setProductToDraft).toHaveBeenCalledTimes(2);
    expect(await mappingRepo.findByPimMasterId(masterId)).toMatchObject({
      medusaProductId: 'prod_repair',
      medusaHandle: masterId,
      ...versionInfo,
    });
    expect(await loadEvent(id)).toMatchObject({ status: 'published', attempts: 2 });
  });

  it('preserves touched price lists when the publish success mapping write fails', async () => {
    const { worker, active, medusa, mappingRepo } = createWorker(dbA);
    active.mockRestore();
    const masterId = randomUUID();
    const versionId = randomUUID();
    const variantId = randomUUID();
    medusa.upsertProduct.mockResolvedValue({
      product: { id: 'prod_retained', variants: [{ id: 'medusa_var_1', metadata: { pimVariantId: variantId } }] },
      action: 'updated',
    });

    const addPricesToPriceList = jest.fn().mockResolvedValue(undefined);
    Object.assign(medusa, {
      ensurePriceList: jest.fn().mockResolvedValue('plist_new'),
      removeProductFromPriceList: jest.fn().mockResolvedValue(undefined),
      addPricesToPriceList,
    });
    await db.insert(pimMedusaMappings).values({
      pimMasterId: masterId,
      medusaProductId: 'prod_retained',
      syncStatus: 'pending',
    });

    const snapshot: PimProductSnapshot = {
      masterId,
      versionId,
      version: 2,
      name: 'Product with membership price',
      status: 'active',
      variants: [{ id: variantId, isDefault: true, status: 'active', basePrice: 10000, membershipPrice: 9500 }],
    };
    const id = await seed(masterId, 'published', 0, {
      payload: { masterId, versionId, changeReason: 'published', snapshot },
    });

    const previousGroup = process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
    await db.execute(
      sql`alter table pim_medusa_mappings add constraint reject_synced_mapping check (sync_status <> 'synced')`,
    );
    process.env.MEDUSA_MEMBERSHIP_GROUP_ID = 'group_test';
    try {
      await worker['processInboxEvent'](await claim(worker, id));

      expect(addPricesToPriceList).toHaveBeenCalledWith('plist_new', expect.any(Array));
      expect(await loadEvent(id)).toMatchObject({ status: 'pending', attempts: 1 });
      expect(await mappingRepo.findByPimMasterId(masterId)).toMatchObject({
        syncStatus: 'failed',
        syncedPriceListIds: ['plist_new'],
      });
    } finally {
      if (previousGroup === undefined) delete process.env.MEDUSA_MEMBERSHIP_GROUP_ID;
      else process.env.MEDUSA_MEMBERSHIP_GROUP_ID = previousGroup;

      await db.execute(sql`alter table pim_medusa_mappings drop constraint reject_synced_mapping`);
    }
  });
});
