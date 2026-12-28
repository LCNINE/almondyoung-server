import type { EntityManager } from '@medusajs/framework/mikro-orm/knex';
import { moduleIntegrationTestRunner } from '@medusajs/test-utils';
import { join } from 'node:path';
import { acquireCustomerMasterLocks, acquireSubjectLock, isRetryableLedgerError } from '../locks';
import PurchaseLimitModuleService, { sumByMaster } from '../service';

jest.setTimeout(120_000);

const pair = { almondUserId: 'user', masterId: 'master' };
const other = { ...pair, masterId: 'other' };

async function waitForBlock(holder: EntityManager, waiterPid: number, pending: Promise<void>) {
  const deadline = Date.now() + 1000;
  const earlyAcquisition = pending.then(() => {
    throw new Error('Skipped lock wait');
  });

  do {
    const [row] = await Promise.race([
      holder.execute('SELECT pg_backend_pid() = ANY(pg_blocking_pids(?)) AS blocked', [waiterPid]),
      earlyAcquisition,
    ]);

    if (row.blocked) return;
  } while (Date.now() < deadline);

  throw new Error('No advisory lock wait observed');
}

moduleIntegrationTestRunner<PurchaseLimitModuleService>({
  moduleName: 'purchaseLimit',
  resolve: './src/modules/purchase-limit',
  pathToMigrations: join(__dirname, '../migrations'),
  testSuite: ({ MikroOrmWrapper, service }) => {
    const fork = () => MikroOrmWrapper.forkManager();

    describe('purchase limit model constraints', () => {
      const claims = () => MikroOrmWrapper.getManager().getKnex()('purchase_limit_claim');
      const reserved = {
        id: 'claim_1',
        almond_user_id: 'user_1',
        master_id: 'master_1',
        cart_id: 'cart_1',
        attempt_id: 'attempt_1',
        quantity: 2,
        status: 'RESERVED',
      };
      const confirmed = {
        ...reserved,
        status: 'CONFIRMED',
        order_id: 'order_1',
        confirmed_at: new Date(),
      };
      const released = {
        ...confirmed,
        status: 'RELEASED',
        release_reason: 'order_canceled',
        released_at: new Date(),
      };
      const checkViolation = { code: '23514' };
      const duplicate = (constraint: string) => ({ code: '23505', constraint });

      it('indexes cart lifecycle lookups across both active and released history', async () => {
        const db = MikroOrmWrapper.getManager().getKnex();
        const index = await db('pg_indexes')
          .first('indexdef')
          .where({ tablename: 'purchase_limit_claim', indexname: 'idx_purchase_limit_cart' });

        expect(index?.indexdef).toMatch(/USING btree \(cart_id\).*cart_id IS NOT NULL.*deleted_at IS NULL/);
        expect(index?.indexdef).not.toContain('status');
      });

      it('rejects_invalid_status_and_nonpositive_qty', async () => {
        for (const patch of [{ status: 'INVALID' }, { quantity: 0 }, { quantity: -1 }]) {
          await expect(claims().insert({ ...reserved, ...patch })).rejects.toMatchObject(checkViolation);
        }
      });

      it('reserved_requires_cart_and_attempt', async () => {
        for (const patch of [
          { cart_id: null },
          { attempt_id: null },
          { order_id: 'order_1' },
          { confirmed_at: new Date() },
          { released_at: new Date() },
          { release_reason: 'order_creation_failed' },
        ]) {
          await expect(claims().insert({ ...reserved, ...patch })).rejects.toMatchObject(checkViolation);
        }
      });

      it('confirmed_requires_order', async () => {
        for (const patch of [
          { order_id: null },
          { confirmed_at: null },
          { released_at: new Date() },
          { release_reason: 'order_canceled' },
        ]) {
          await expect(claims().insert({ ...confirmed, ...patch })).rejects.toMatchObject(checkViolation);
        }
        await claims().insert({ ...confirmed, cart_id: null, attempt_id: null, almond_user_id: null });
        await expect(service.listPurchaseLimitClaims()).resolves.toMatchObject([
          { order_id: 'order_1', almond_user_id: null, quantity: 2 },
        ]);
      });

      it('release_requires_reason_and_time', async () => {
        for (const patch of [
          { released_at: null },
          { release_reason: null },
          { release_reason: 'refund' },
          { order_id: null },
          { order_id: null, confirmed_at: null },
          { cart_id: null, order_id: null, confirmed_at: null, release_reason: 'order_creation_failed' },
        ]) {
          await expect(claims().insert({ ...released, ...patch })).rejects.toMatchObject(checkViolation);
        }
      });

      it('rejects_blank_identifiers', async () => {
        for (const key of ['almond_user_id', 'master_id', 'cart_id', 'order_id', 'attempt_id']) {
          await expect(claims().insert({ ...confirmed, [key]: ' \t' })).rejects.toMatchObject(checkViolation);
        }
      });

      it('active_cart_unique_allows_new_attempt_after_release', async () => {
        await claims().insert(reserved);
        const retry = { ...reserved, id: 'claim_2', attempt_id: 'attempt_2' };
        await expect(claims().insert(retry)).rejects.toMatchObject(duplicate('uq_purchase_limit_active_cart_master'));
        await claims().where({ id: reserved.id }).update({
          status: 'RELEASED',
          released_at: new Date(),
          release_reason: 'order_creation_failed',
        });
        await claims().insert(retry);
        await expect(claims().select('quantity')).resolves.toEqual([{ quantity: 2 }, { quantity: 2 }]);
      });

      it('same_attempt_and_order_remain_unique_after_release', async () => {
        await claims().insert(released);
        await expect(claims().insert({ ...reserved, id: 'claim_2' })).rejects.toMatchObject(
          duplicate('uq_purchase_limit_cart_attempt_master'),
        );
        await expect(claims().insert({ ...confirmed, id: 'claim_3', cart_id: null })).rejects.toMatchObject(
          duplicate('uq_purchase_limit_order_master'),
        );
      });
    });

    describe('checkout reservations', () => {
      const db = () => fork().getKnex();
      const metadata = (limit: number | null, master = 'master') => ({
        pimMasterId: master,
        pimPurchaseConstraint: limit === null ? null : { lifetimeQuantityLimit: limit },
      });
      const line = { masterId: 'master', quantity: 1, lifetimeLimit: 5 };
      const second = { ...line, masterId: 'other' };
      const input = { cartId: 'a', attemptId: 'run', almondUserId: 'user', masters: [line], enforce: true };
      const next = { ...input, cartId: 'b', attemptId: 'next' };
      const claims = () => db()('purchase_limit_claim');

      beforeEach(async () => {
        // The module runner migrates only purchase_limit. Provide the Core columns read by this service.
        await db().raw(`
          CREATE TABLE customer (id text PRIMARY KEY, metadata jsonb, deleted_at timestamptz);
          CREATE TABLE cart (id text PRIMARY KEY, customer_id text, completed_at timestamptz, deleted_at timestamptz);
          CREATE TABLE order_cart (cart_id text, order_id text, deleted_at timestamptz);
          CREATE TABLE "order" (
            id text PRIMARY KEY, customer_id text, status text DEFAULT 'pending', is_draft_order boolean DEFAULT false,
            created_at timestamptz DEFAULT now(), canceled_at timestamptz, deleted_at timestamptz, metadata jsonb
          );
          CREATE TABLE product (id text PRIMARY KEY, status text, metadata jsonb, deleted_at timestamptz);
        `);
        await db()('customer').insert({ id: 'customer', metadata: { almond_user_id: 'user' } });
        await db()('cart').insert(['a', 'b', 'c'].map((id) => ({ id, customer_id: 'customer' })));
        await db()('product').insert([
          { id: 'p', status: 'published', metadata: metadata(5) },
          { id: 'q', status: 'published', metadata: metadata(5, 'other') },
        ]);
      });

      const facts = {
        orderId: 'order',
        cartId: 'a',
        almondUserId: 'user',
        createdAt: new Date('2026-01-01'),
        canceledAt: null,
        masters: [{ masterId: 'master', quantity: 1 }],
      };

      async function placeOrder() {
        await db()('order').insert({ id: facts.orderId, customer_id: 'customer', created_at: facts.createdAt });
        await db()('order_cart').insert({ cart_id: facts.cartId, order_id: facts.orderId });
        await db()('cart').where({ id: facts.cartId }).update({ completed_at: facts.createdAt });
      }

      async function cancelOrder() {
        await db()('order').update({ status: 'canceled', canceled_at: new Date() });
      }

      it('confirms an unpaid order from all reserved rows, keeps initial quantities and ignores delayed compensation', async () => {
        const { createdClaimIds } = await service.consumeBatch({ ...input, masters: [line, second] });
        await placeOrder();

        const original = { ...facts, masters: [line, second] };
        await expect(service.confirmOrder(original)).resolves.toBe('applied');
        await expect(service.confirmOrder(original)).resolves.toBe('already');
        await service.releaseFailedAttempt({ ...input, createdClaimIds });
        await expect(service.releaseOrder({ ...facts, canceledAt: new Date() })).resolves.toBe('conflict');

        expect(await claims().where({ status: 'CONFIRMED', order_id: 'order', quantity: 1 })).toHaveLength(2);
        await cancelOrder();
        await expect(service.releaseOrder(facts)).resolves.toBe('applied');
        await expect(service.releaseOrder(facts)).resolves.toBe('already');
        expect(
          await claims().where({ status: 'RELEASED', release_reason: 'order_canceled', quantity: 1 }),
        ).toHaveLength(2);
        expect(await service.getPurchasedQuantities('user', ['master'])).toEqual(new Map([['master', 0]]));
      });

      it.each(['confirmOrder', 'releaseOrder'] as const)(
        '%s refuses to attach an old reservation to a different or unproven order even with enforcement off',
        async (method) => {
          await service.consumeBatch({ ...input, enforce: false });
          await placeOrder();
          if (method === 'releaseOrder') await cancelOrder();

          const { masters, ...identity } = facts;
          await expect(service[method](identity)).resolves.toBe('conflict');
          await expect(service[method]({ ...facts, masters: [{ ...line, quantity: 3 }] })).resolves.toBe('conflict');
          await expect(service[method]({ ...facts, masters: [second] })).resolves.toBe('conflict');
          await expect(service[method]({ ...facts, masters: [...masters, second] })).resolves.toBe('conflict');
          expect(await claims()).toMatchObject([{ order_id: null, status: 'RESERVED', quantity: 1 }]);

          await expect(service[method](facts)).resolves.toBe('applied');
          await expect(service[method](identity)).resolves.toBe('already');

          const status = method === 'releaseOrder' ? 'RELEASED' : 'CONFIRMED';
          expect(await claims()).toMatchObject([{ order_id: facts.orderId, status, quantity: 1 }]);
        },
      );

      it('serializes live reservation confirmation, duplicate backfill and cancellation before placed', async () => {
        const { createdClaimIds } = await service.consumeBatch(input);
        await placeOrder();
        await cancelOrder();

        const results = await Promise.all([
          service.releaseOrder(facts),
          service.confirmOrder(facts),
          service.upsertHistoricalOrder(facts),
        ]);

        expect(results.sort()).toEqual(['already', 'already', 'applied']);
        expect(await claims()).toMatchObject([
          { id: createdClaimIds[0], order_id: 'order', status: 'RELEASED', release_reason: 'order_canceled' },
        ]);
      });

      it('does not let shopper-supplied metadata veto confirmation or full cancellation of a native reservation', async () => {
        await service.consumeBatch(input);
        await placeOrder();
        await db()('order').update({ metadata: { source: 'cafe24' } });

        await expect(service.confirmOrder(facts)).resolves.toBe('applied');
        await cancelOrder();
        await expect(service.releaseOrder(facts)).resolves.toBe('applied');
        expect(await claims()).toMatchObject([{ status: 'RELEASED', order_id: facts.orderId }]);
      });

      it('rejects late success when there is only a released failure', async () => {
        const { createdClaimIds } = await service.consumeBatch(input);
        await service.releaseFailedAttempt({ ...input, createdClaimIds });
        await placeOrder();

        await expect(service.confirmOrder(facts)).resolves.toBe('conflict');
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        expect(await claims()).toMatchObject([{ status: 'RELEASED', order_id: null }]);
      });

      it('matches only the current attempt after retry, including explicit operator repair', async () => {
        const first = await service.consumeBatch(input);
        await service.releaseFailedAttempt({ ...input, createdClaimIds: first.createdClaimIds });
        const { createdClaimIds } = await service.consumeBatch({ ...input, attemptId: 'retry' });
        await placeOrder();

        const exact = { attemptId: 'retry', createdClaimIds };
        await expect(service.upsertHistoricalOrder(facts, { ...exact, attemptId: 'run' })).resolves.toBe('conflict');
        await expect(
          service.upsertHistoricalOrder(facts, { ...exact, createdClaimIds: first.createdClaimIds }),
        ).resolves.toBe('conflict');
        await expect(service.upsertHistoricalOrder(facts, exact)).resolves.toBe('applied');
        await expect(service.upsertHistoricalOrder(facts, exact)).resolves.toBe('conflict');
        expect(await claims().where({ status: 'CONFIRMED' })).toMatchObject([{ id: createdClaimIds[0] }]);
      });

      it('reports missing capture, recovers original quantity once and never overwrites mismatched facts', async () => {
        await placeOrder();
        await expect(service.confirmOrder(facts)).resolves.toBe('missing');
        const historical = { ...facts, masters: [{ masterId: 'master', quantity: 8 }] };

        expect(
          (
            await Promise.all([service.upsertHistoricalOrder(historical), service.upsertHistoricalOrder(historical)])
          ).sort(),
        ).toEqual(['already', 'applied']);
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        await expect(service.consumeBatch(next)).rejects.toThrow('PURCHASE_LIMIT_EXCEEDED');
        const captured = await claims();
        expect(captured).toMatchObject([{ quantity: 8, status: 'CONFIRMED' }]);
        expect(new Date(captured[0].confirmed_at)).toEqual(facts.createdAt);

        await cancelOrder();
        await expect(service.upsertHistoricalOrder(historical)).resolves.toBe('applied');
        await expect(service.confirmOrder(facts)).resolves.toBe('already');
        expect(await claims()).toMatchObject([{ quantity: 8, status: 'RELEASED' }]);
      });

      it('refuses wrong cart, wrong owner, draft, duplicate links and unproven withdrawal', async () => {
        await placeOrder();
        await expect(service.upsertHistoricalOrder({ ...facts, cartId: 'b' })).resolves.toBe('conflict');
        await expect(service.upsertHistoricalOrder({ ...facts, cartId: null })).resolves.toBe('conflict');
        await expect(service.upsertHistoricalOrder({ ...facts, almondUserId: 'different' })).resolves.toBe('conflict');
        await db()('order').update({ customer_id: 'someone_else' });
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        await db()('order').update({ customer_id: 'customer', is_draft_order: true });
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        await db()('order').update({ is_draft_order: false });
        await db()('order_cart').insert({ cart_id: 'b', order_id: 'order' });
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        await db()('order_cart').where({ cart_id: 'b' }).delete();
        await db()('customer').update({ metadata: {} });
        await expect(service.upsertHistoricalOrder({ ...facts, almondUserId: null })).resolves.toBe('conflict');
        await db()('customer').update({ metadata: { withdrawn_at: 'invalid', almond_user_id: null } });
        await expect(service.upsertHistoricalOrder({ ...facts, almondUserId: null })).resolves.toBe('conflict');
        expect(await claims()).toHaveLength(0);
      });

      it('unlinks each subject including all states once, preserving other users and detached cancellation', async () => {
        await service.consumeBatch(input);
        await expect(service.unlinkUser('user')).rejects.toThrow('PURCHASE_LIMIT_CONFLICT');
        await placeOrder();
        await service.confirmOrder(facts);
        await service.consumeBatch(next);
        const third = { ...next, cartId: 'c' };
        const { createdClaimIds } = await service.consumeBatch(third);
        await service.releaseFailedAttempt({ ...third, createdClaimIds });
        await claims().insert({
          id: 'other',
          almond_user_id: 'other',
          master_id: 'master',
          cart_id: 'other',
          quantity: 1,
          status: 'RESERVED',
          attempt_id: 'other',
        });
        await db()('customer').update({
          metadata: { almond_user_id: null, withdrawn_at: '2026-05-01' },
          deleted_at: new Date(),
        });

        await expect(service.unlinkUser('user')).resolves.toBe(3);
        await expect(service.unlinkUser('user')).resolves.toBe(0);
        expect(await claims().whereNull('almond_user_id').orderBy('cart_id')).toMatchObject([
          { status: 'CONFIRMED', order_id: 'order', quantity: 1 },
          { status: 'RESERVED', quantity: 1 },
          { status: 'RELEASED', quantity: 1 },
        ]);
        expect(await claims().where({ almond_user_id: 'other' })).toHaveLength(1);

        const detached = { ...facts, almondUserId: null };
        await expect(service.upsertHistoricalOrder(facts)).resolves.toBe('conflict');
        await expect(service.upsertHistoricalOrder(detached)).resolves.toBe('already');
        await cancelOrder();
        await expect(service.releaseOrder(detached)).resolves.toBe('applied');
        expect(await claims().where({ cart_id: 'a' })).toMatchObject([
          { status: 'RELEASED', quantity: 1, almond_user_id: null },
        ]);
      });

      async function observedWait(observer: EntityManager, pid: number) {
        const deadline = Date.now() + 1500;
        while (Date.now() < deadline) {
          const [row] = await observer.execute(
            `SELECT EXISTS (SELECT FROM pg_stat_activity
               WHERE datname = current_database() AND ? = ANY(pg_blocking_pids(pid))) AS blocked`,
            [pid],
          );

          if (row.blocked) return true;
        }

        return false;
      }

      it.each(['withdrawal', 'cancel', 'link', 'owner', 'cafe24', 'incomplete'])(
        'rechecks %s after a real backfill lock wait',
        async (change) => {
          await placeOrder();
          const holder = fork();

          await holder.begin();
          try {
            const [{ pid }] = await holder.execute('SELECT pg_backend_pid() AS pid');
            if (change === 'withdrawal') {
              await holder.execute(
                `UPDATE customer SET metadata = '{"withdrawn_at":"2026-01-10"}', deleted_at = now()`,
              );
            } else {
              await acquireCustomerMasterLocks(holder, [pair]);
            }

            const pending = service.upsertHistoricalOrder(facts);
            const blocked = await observedWait(fork(), pid);

            if (change === 'cancel')
              await holder.execute(`UPDATE "order" SET status = 'canceled', canceled_at = now()`);
            if (change === 'link') await holder.execute("UPDATE order_cart SET cart_id = 'b'");
            if (change === 'owner') await holder.execute("UPDATE cart SET customer_id = 'other' WHERE id = 'a'");
            if (change === 'cafe24') await holder.execute(`UPDATE "order" SET metadata = '{"source":"Cafe24"}'`);
            if (change === 'incomplete') await holder.execute("UPDATE cart SET completed_at = NULL WHERE id = 'a'");
            await holder.commit();
            await expect(pending).resolves.toBe(change === 'cancel' ? 'applied' : 'conflict');
            expect(blocked).toBe(true);

            if (change === 'cancel') {
              expect(await claims()).toMatchObject([{ status: 'RELEASED', quantity: 1 }]);
            } else {
              expect(await claims()).toHaveLength(0);
            }
          } finally {
            if (holder.isInTransaction()) await holder.rollback();
          }
        },
      );

      it('concurrent_different_carts_same_user_master_limit_one on first purchase', async () => {
        await db()('product')
          .where({ id: 'p' })
          .update({ metadata: metadata(1) });
        const results = await Promise.allSettled([service.consumeBatch(input), service.consumeBatch(next)]);
        expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
        expect(results).toContainEqual({
          status: 'rejected',
          reason: expect.objectContaining({ message: 'PURCHASE_LIMIT_EXCEEDED' }),
        });
        expect(await service.getPurchasedQuantities('user', ['master'])).toEqual(new Map([['master', 1]]));
      });

      it('reverse_two_master_batches_no_deadlock', async () => {
        await Promise.all([
          service.consumeBatch({ ...input, masters: [line, second] }),
          service.consumeBatch({ ...next, masters: [second, line] }),
        ]);
        expect(await claims()).toHaveLength(4);
      });

      it('lock_timeout_rolls_back_and_retry_possible while an unrelated Master is available', async () => {
        const holder = fork();
        await holder.begin();
        try {
          await acquireCustomerMasterLocks(holder, [pair]);
          await service.consumeBatch({ ...next, masters: [second] });
          await expect(service.consumeBatch(input)).rejects.toMatchObject({ code: '55P03' });
          expect(await claims().where({ cart_id: 'a' })).toHaveLength(0);
        } finally {
          await holder.rollback();
        }
        await expect(service.consumeBatch(input)).resolves.toMatchObject({ outcome: 'reserved' });
      });

      it('cannot attribute a reservation to an unrelated or withdrawn customer, even when enforcement is off', async () => {
        await expect(service.consumeBatch({ ...input, enforce: false, almondUserId: 'different' })).rejects.toThrow(
          'PURCHASE_LIMIT_UNRESOLVED',
        );
        await db()('customer').update({ metadata: { almond_user_id: 'user', withdrawn_at: '2026-01-01' } });
        await expect(service.consumeBatch({ ...input, enforce: false })).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
        expect(await claims()).toHaveLength(0);
      });

      it('rejects multiple active customers for the same almond_user_id', async () => {
        await db()('customer').insert({ id: 'copy', metadata: { almond_user_id: 'user' } });
        await expect(service.consumeBatch(input)).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
        expect(await claims()).toHaveLength(0);
      });

      it('batch_last_master_exceeds_no_rows', async () => {
        await expect(service.consumeBatch({ ...input, masters: [line, { ...second, quantity: 6 }] })).rejects.toThrow(
          'PURCHASE_LIMIT_EXCEEDED',
        );
        expect(await claims()).toHaveLength(0);
      });

      it('second_insert_failure_rolls_back_first', async () => {
        await db().raw("ALTER TABLE purchase_limit_claim ADD CONSTRAINT fail_second CHECK (master_id <> 'other')");
        try {
          await expect(service.consumeBatch({ ...input, masters: [line, second] })).rejects.toMatchObject({
            code: '23514',
          });
        } finally {
          await db().raw('ALTER TABLE purchase_limit_claim DROP CONSTRAINT fail_second');
        }
        expect(await claims()).toHaveLength(0);
      });

      it('same_attempt_same_payload_no_duplicate, changed payload and different owner conflict', async () => {
        const first = await service.consumeBatch({ ...input, masters: [line, { ...line, quantity: 3 }] });
        expect(first.createdClaimIds).toHaveLength(1);
        await db()('product')
          .where({ id: 'p' })
          .update({ metadata: metadata(3) });
        await expect(
          service.consumeBatch({ ...input, masters: [{ ...line, quantity: 4, lifetimeLimit: 3 }] }),
        ).resolves.toEqual({
          outcome: 'already-reserved',
          claimIds: first.createdClaimIds,
          createdClaimIds: [],
        });
        for (const mismatch of [input, { ...input, attemptId: 'new' }, { ...input, almondUserId: 'wrong' }]) {
          await expect(service.consumeBatch(mismatch)).rejects.toThrow('PURCHASE_LIMIT_CONFLICT');
        }
        expect(await claims()).toMatchObject([{ quantity: 4, status: 'RESERVED' }]);
      });

      it('no_limit_item_recorded_even_enforcement_off and active_product_version_change_keeps_sum', async () => {
        await db()('product')
          .where({ id: 'p' })
          .update({ metadata: metadata(null) });
        await service.consumeBatch({ ...input, enforce: false, masters: [{ ...line, quantity: 2 }] });
        await service.consumeBatch({ ...next, masters: [{ ...line, lifetimeLimit: 1 }] });
        await db()('product').where({ id: 'p' }).update({ status: 'draft' });
        await db()('product').insert({ id: 'replacement', status: 'published', metadata: metadata(2) });
        await expect(service.consumeBatch({ ...next, cartId: 'c' })).rejects.toThrow('PURCHASE_LIMIT_EXCEEDED');
        expect(await service.getPurchasedQuantities('user', ['master'])).toEqual(new Map([['master', 3]]));
      });

      it('does not treat missing or ambiguous published metadata as unlimited', async () => {
        await db()('product').insert({ id: 'copy', status: 'published', metadata: metadata(5) });
        await expect(service.consumeBatch(input)).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
        await db()('product').whereIn('id', ['copy', 'p']).update({ status: 'draft' });
        await expect(service.consumeBatch(input)).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
        expect(await claims()).toHaveLength(0);
      });

      it('rejects a matching replay after the cart customer changes', async () => {
        await service.consumeBatch(input);
        await db()('cart').where({ id: 'a' }).update({ customer_id: 'new' });
        await expect(service.consumeBatch(input)).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
        expect(await claims()).toMatchObject([{ status: 'RESERVED', almond_user_id: 'user' }]);
      });

      it.each(['limit', 'withdrawal', 'completion', 'reassignment'])(
        'rechecks %s after waiting for the real lock',
        async (change) => {
          const holder = fork();
          const observer = fork();
          await holder.begin();
          try {
            const [{ pid }] = await holder.execute('SELECT pg_backend_pid() AS pid');
            if (change === 'reassignment')
              await holder.execute("SELECT id FROM customer WHERE id = 'customer' FOR UPDATE");
            else if (change !== 'withdrawal') await acquireCustomerMasterLocks(holder, [pair]);
            else await holder.execute("UPDATE customer SET metadata = '{}'::jsonb WHERE id = 'customer'");
            const pending = service.consumeBatch({ ...input, masters: [{ ...line, quantity: 4 }] });
            const rejected = expect(pending).rejects.toThrow(
              change === 'limit' ? 'PURCHASE_LIMIT_EXCEEDED' : 'PURCHASE_LIMIT_UNRESOLVED',
            );
            const blocked = await observedWait(observer, pid);
            if (change === 'limit')
              await holder.execute("UPDATE product SET metadata = ?::jsonb WHERE id = 'p'", [
                JSON.stringify(metadata(3)),
              ]);
            if (change === 'completion') await holder.execute("UPDATE cart SET completed_at = now() WHERE id = 'a'");
            if (change === 'reassignment') await holder.execute("UPDATE cart SET customer_id = 'new' WHERE id = 'a'");
            await holder.commit();
            await rejected;
            expect(blocked).toBe(true);
            expect(await claims()).toHaveLength(0);
          } finally {
            if (holder.isInTransaction()) await holder.rollback();
          }
        },
      );

      it('compensation_other_attempt_ids_no_release and released_attempt_replay_does_not_resurrect', async () => {
        const { createdClaimIds } = await service.consumeBatch(input);
        const compensation = { cartId: input.cartId, attemptId: input.attemptId, createdClaimIds };
        await service.releaseFailedAttempt({ ...compensation, attemptId: 'wrong' });
        await service.releaseFailedAttempt({ ...compensation, createdClaimIds: [] });
        expect(await claims()).toMatchObject([{ status: 'RESERVED' }]);
        await service.releaseFailedAttempt(compensation);
        await expect(service.consumeBatch(input)).rejects.toThrow('PURCHASE_LIMIT_CONFLICT');
        await service.consumeBatch({ ...input, attemptId: 'new' });
        await service.releaseFailedAttempt(compensation);
        expect(await claims().where({ status: 'RESERVED' })).toMatchObject([{ attempt_id: 'new' }]);
        expect(await claims().where({ status: 'RELEASED' })).toMatchObject([
          { release_reason: 'order_creation_failed' },
        ]);
      });

      it.each(['completed', 'linked', 'missing'])('retains reservation if cart is %s', async (state) => {
        const { createdClaimIds } = await service.consumeBatch(input);
        if (state === 'completed') await db()('cart').where({ id: 'a' }).update({ completed_at: new Date() });
        if (state === 'linked') await db()('order_cart').insert({ cart_id: 'a', order_id: 'order' });
        if (state === 'missing') await db()('cart').where({ id: 'a' }).delete();
        await service.releaseFailedAttempt({ cartId: 'a', attemptId: 'run', createdClaimIds });
        expect(await claims()).toMatchObject([{ status: 'RESERVED' }]);
      });

      it('does not create a new reservation for an existing order', async () => {
        await db()('order').insert({ id: 'order' });
        await db()('order_cart').insert({ cart_id: 'a', order_id: 'order' });
        await expect(service.consumeBatch(input)).resolves.toMatchObject({
          outcome: 'already-ordered',
          createdClaimIds: [],
        });
        expect(await claims()).toHaveLength(0);
      });
    });

    it('active_sum_excludes_released_and_unlinked', async () => {
      const claim = (id: string, quantity: number) => ({
        id,
        cart_id: id,
        attempt_id: id,
        quantity,
        status: 'RESERVED',
        almond_user_id: 'user',
        master_id: 'master',
      });
      const special = "m,'?{}";

      await fork()
        .getKnex()('purchase_limit_claim')
        .insert([
          claim('a', 2),
          { ...claim('b', 3), status: 'CONFIRMED', order_id: 'order', confirmed_at: new Date() },
          { ...claim('c', 9), status: 'RELEASED', released_at: new Date(), release_reason: 'order_creation_failed' },
          { ...claim('d', 4), almond_user_id: null },
          { ...claim('e', 5), deleted_at: new Date() },
          { ...claim('f', 6), almond_user_id: 'another' },
          { ...claim('g', 7), master_id: special },
          { ...claim('h', 8), master_id: 'omitted' },
        ]);

      await expect(service.getPurchasedQuantities('user', ['master', 'missing', special, 'master'])).resolves.toEqual(
        new Map([
          ['master', 5],
          ['missing', 0],
          [special, 7],
        ]),
      );
      await expect(service.getPurchasedQuantities('user', [])).resolves.toEqual(new Map());
    });

    it('rejects locks and SUM outside a transaction', async () => {
      const em = fork();

      await expect(acquireSubjectLock(em, { cartId: 'cart' })).rejects.toThrow(/transaction/i);
      await expect(acquireCustomerMasterLocks(em, [pair])).rejects.toThrow(/transaction/i);
      await expect(sumByMaster(em, 'user', ['master'])).rejects.toThrow(/transaction/i);
    });

    it('holds distinct subject and pair keys with full PostgreSQL hash precision', async () => {
      await fork().transactional(async (em) => {
        await acquireSubjectLock(em, { cartId: 'cart' });
        await acquireCustomerMasterLocks(em, [other, pair, pair]);

        const held = await em.execute(
          `SELECT ((classid::bigint << 32) | objid::bigint)::text AS id
           FROM pg_locks WHERE pid = pg_backend_pid() AND locktype = 'advisory' AND granted`,
        );
        const expected = await em.execute(
          `SELECT (hashtextextended('["cart","cart"]', 0) & 9223372036854775807)::text AS id
           UNION ALL SELECT (hashtextextended('["pair","user","master"]', 0) | '-9223372036854775808'::bigint)::text
           UNION ALL SELECT (hashtextextended('["pair","user","other"]', 0) | '-9223372036854775808'::bigint)::text`,
        );

        expect(held).toHaveLength(3);
        expect(held).toEqual(expect.arrayContaining(expected));
      });
    });

    it.each(['commit', 'rollback'] as const)(
      'lock_waits_for_same_pair_but_not_different_pair, release_on_commit_and_rollback, read_after_wait_sees_committed_row (%s)',
      async (end) => {
        const holder = fork();
        const waiter = fork();

        await holder.begin();
        await waiter.begin();

        try {
          const [{ pid, isolation }] = await waiter.execute(
            "SELECT pg_backend_pid() AS pid, current_setting('transaction_isolation') AS isolation",
          );
          expect(isolation).toBe('read committed');

          await acquireSubjectLock(holder, { cartId: 'cart' });
          await acquireCustomerMasterLocks(holder, [pair]);
          await acquireSubjectLock(waiter, { orderId: 'cart' });
          await acquireCustomerMasterLocks(waiter, [other]);

          const pending = acquireCustomerMasterLocks(waiter, [pair, pair]);
          try {
            await waitForBlock(holder, pid, pending);
            await holder.execute(
              `INSERT INTO purchase_limit_claim (id, almond_user_id, master_id, cart_id, attempt_id, quantity, status)
               VALUES ('claim', 'user', 'master', 'cart', 'attempt', 2, 'RESERVED')`,
            );
            expect(await sumByMaster(holder, 'user', ['master'])).toEqual(new Map([['master', 2]]));
          } finally {
            await holder[end]();
            await pending;
          }

          expect(await sumByMaster(waiter, 'user', ['master'])).toEqual(
            new Map([['master', end === 'commit' ? 2 : 0]]),
          );
        } finally {
          if (holder.isInTransaction()) await holder.rollback();
          if (waiter.isInTransaction()) await waiter.rollback();
        }
      },
    );

    it('times out on the same cart, rolls back and classifies the real SQLSTATE', async () => {
      const holder = fork();

      await holder.begin();
      try {
        await acquireSubjectLock(holder, { cartId: 'cart' });
        const attempt = fork().transactional(async (em) => {
          await acquireSubjectLock(em, { cartId: 'cart' });
        });

        await expect(attempt).rejects.toMatchObject({ code: '55P03' });
        await expect(attempt.catch(isRetryableLedgerError)).resolves.toBe(true);
      } finally {
        await holder.rollback();
      }
    });
  },
});
