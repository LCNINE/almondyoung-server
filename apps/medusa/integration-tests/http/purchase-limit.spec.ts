import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { cancelOrderWorkflow } from '@medusajs/medusa/core-flows';
import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import jwt from 'jsonwebtoken';
import { handleAwaitingDepositProjection, handleCancelProjection } from '../../src/api/hooks/payment-events/route';
import { PURCHASE_LIMIT_MODULE } from '../../src/modules/purchase-limit';
import type PurchaseLimitModuleService from '../../src/modules/purchase-limit/service';
import maintenance, {
  auditPurchaseLimit,
  backfillPurchaseLimit,
  reportReservations,
} from '../../src/scripts/purchase-limit-maintenance';
import handlePurchaseLimitOrder from '../../src/subscribers/purchase-limit-order';
import { listCandidateOrderIds, readOriginalOrderFacts } from '../../src/workflows/purchase-limit/read-order-facts';
import { partialCancelOrder } from '../../src/workflows/orders/partial-cancel/partial-cancel-order';
import { PROMOTION_META_MODULE } from '../../src/modules/promotion-meta';
import type PromotionMetaModuleService from '../../src/modules/promotion-meta/service';
import {
  FakeWallet,
  loadOrder,
  setupCommerce,
  WALLET_BASE_URL,
  type Commerce,
} from './fixtures/partial-cancel-fixture';

jest.setTimeout(300_000);

const master = 'a1000000-0000-4000-8000-000000000001';
const almondUserId = 'a1000000-0000-4000-8000-000000000002';
const exceeded = 'PURCHASE_LIMIT_EXCEEDED';

medusaIntegrationTestRunner({
  inApp: true,
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    const initialFlag = process.env.PURCHASE_LIMIT_ENFORCED;
    let commerce: Commerce;
    let headers: Record<string, string>;
    let customerId: string;

    const db = () => getContainer().resolve(ContainerRegistrationKeys.PG_CONNECTION);
    const project = async (sku: 'A' | 'B', metadata: Record<string, unknown>) => {
      const { product_id } = await db()('product_variant').where({ id: commerce.variants[sku] }).first('product_id');
      await db()('product')
        .where({ id: product_id })
        .update({ metadata, ...(sku === 'A' && { handle: master }) });
    };

    beforeAll(async () => {
      commerce = await setupCommerce({ api, getContainer });
      const customer = await getContainer()
        .resolve(Modules.CUSTOMER)
        .createCustomers({
          email: 'purchase-limit@test.example',
          has_account: true,
          metadata: { almond_user_id: almondUserId },
        });
      customerId = customer.id;
      const jwtSecret = getContainer().resolve(ContainerRegistrationKeys.CONFIG_MODULE).projectConfig.http.jwtSecret;

      headers = {
        ...commerce.storeHeaders.headers,
        authorization: `Bearer ${jwt.sign({ actor_id: customer.id, actor_type: 'customer', auth_identity_id: 'test' }, jwtSecret)}`,
      };

      for (const sku of ['A', 'B'] as const) {
        await project(sku, { pimMasterId: master, pimPurchaseConstraint: { lifetimeQuantityLimit: 3 } });
      }
    });

    beforeEach(() => {
      process.env.PURCHASE_LIMIT_ENFORCED = 'true';
    });

    afterEach(() => {
      if (initialFlag === undefined) delete process.env.PURCHASE_LIMIT_ENFORCED;
      else process.env.PURCHASE_LIMIT_ENFORCED = initialFlag;
    });

    const post = (endpoint: string, body: Record<string, unknown>) =>
      api.post(endpoint, body, { headers, validateStatus: () => true });
    const line = (sku: 'A' | 'B', quantity: number) => ({ variant_id: commerce.variants[sku], quantity });
    const create = (...items: ReturnType<typeof line>[]) =>
      post('/store/carts', { region_id: commerce.regionId, sales_channel_id: commerce.salesChannelId, items });
    const used = (quantity: number) =>
      db()('purchase_limit_claim').insert({
        id: 'purchase-limit-cart-fixture',
        almond_user_id: almondUserId,
        master_id: master,
        order_id: 'past-purchase-limit-order',
        quantity,
        status: 'CONFIRMED',
        confirmed_at: new Date(),
      });

    const expectExceeded = (response: { status: number; data: { message?: string } }) => {
      expect(response.status).toBeGreaterThanOrEqual(400);
      expect(response.status).toBeLessThan(500);
      expect(response.data.message).toContain(exceeded);
    };

    const expectClaimCount = async (quantity: number) => {
      const [{ count }] = await db()('purchase_limit_claim').count('id as count');
      expect(Number(count)).toBe(quantity);
    };

    describe('ordinary checkout', () => {
      const wallet = new FakeWallet();
      beforeAll(() => wallet.start());
      afterAll(() => wallet.stop());
      beforeEach(async () => {
        wallet.reset();
        // The cart tests deliberately project A and B onto one Master. Checkout needs a single published version.
        await project('B', {});
      });

      const startPayment = async (collectionId: string) => {
        const session = await api.post(
          `/store/payment-collections/${collectionId}/payment-sessions`,
          { provider_id: 'pp_almond-payment_almond-payment' },
          { headers },
        );
        return session.data.payment_collection.payment_sessions[0].data.intentId as string;
      };
      const ready = async (promoCode?: string, quantity = 2) => {
        const { data } = await api.post(
          '/store/carts',
          {
            region_id: commerce.regionId,
            sales_channel_id: commerce.salesChannelId,
            email: 'purchase-limit@test.example',
            items: [line('A', quantity)],
            shipping_address: {
              first_name: '홍',
              last_name: '길동',
              address_1: '서울 중구 세종대로 110',
              city: '서울',
              country_code: 'kr',
              postal_code: '04524',
              phone: '01000000000',
            },
          },
          { headers },
        );
        const cartId = data.cart.id as string;
        await api.post(
          `/store/carts/${cartId}/shipping-methods/bulk`,
          { option_ids: [commerce.groups.cond.shippingOptionId] },
          { headers },
        );
        if (promoCode) await api.post(`/store/carts/${cartId}/promotions`, { promo_codes: [promoCode] }, { headers });
        const collection = await api.post('/store/payment-collections', { cart_id: cartId }, { headers });
        const collectionId = collection.data.payment_collection.id as string;
        const intentId = await startPayment(collectionId);
        return { cartId, collectionId, intentId };
      };
      const promotionMeta = () => getContainer().resolve<PromotionMetaModuleService>(PROMOTION_META_MODULE);
      const issueCoupon = async (code: string) => {
        const { data } = await api.post(
          '/admin/promotions',
          {
            code,
            type: 'standard',
            is_automatic: false,
            status: 'active',
            application_method: { type: 'percentage', value: 10, target_type: 'order', currency_code: 'krw' },
            additional_data: { visibility: 'assigned_only' },
          },
          commerce.adminHeaders,
        );
        const promotionId = data.promotion.id as string;
        await promotionMeta().issueGrantWithSlot({
          promotion_id: promotionId,
          customer_id: customerId,
          issue_key: code,
          issued_via: 'admin_manual',
          expires_at: null,
          now: new Date(),
          max_claims: null,
          enforce_cap: false,
        });
        return promotionId;
      };
      const claims = (cartId: string) => db()('purchase_limit_claim').where({ cart_id: cartId });
      const waitForClaim = async (cartId: string, orderId: string, status: 'CONFIRMED' | 'RELEASED') => {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          const rows = await claims(cartId).where({ order_id: orderId, status });
          if (rows.length) return rows;
          await new Promise((resolve) => setTimeout(resolve, 30));
        }
        throw new Error(`Expected ${status} for ${orderId}, got ${(await claims(cartId)).map((row) => row.status)}`);
      };
      const complete = (cartId: string) => post(`/store/carts/${cartId}/complete`, {});
      const reservation = {
        almond_user_id: almondUserId,
        master_id: master,
        quantity: 2,
        status: 'CONFIRMED',
        attempt_id: expect.any(String),
      };

      it('rejects a previously valid cart if another order used the remaining limit before checkout', async () => {
        const { cartId, intentId } = await ready();
        await used(2);
        wallet.simulateCheckout(intentId);
        expectExceeded(await complete(cartId));
        expect(await claims(cartId)).toHaveLength(0);
        expect(await db()('order_cart').where({ cart_id: cartId }).whereNull('deleted_at')).toHaveLength(0);
        expect(await db()('cart').where({ id: cartId }).first('completed_at')).toEqual({ completed_at: null });
        await expectClaimCount(1);
      });

      it('allows only one of two concurrent carts spending the same lifetime limit', async () => {
        const carts = [await ready(), await ready()];
        for (const cart of carts) wallet.simulateCheckout(cart.intentId);
        const results = await Promise.all(carts.map(({ cartId }) => complete(cartId)));
        const winner = results.findIndex((result) => result.data.type === 'order');
        expect(winner).toBeGreaterThanOrEqual(0);
        expectExceeded(results[1 - winner]);
        expect(await waitForClaim(carts[winner].cartId, results[winner].data.order.id, 'CONFIRMED')).toMatchObject([
          reservation,
        ]);
        expect(await db()('order_cart').whereNull('deleted_at')).toHaveLength(1);
        await expectClaimCount(1);
      });

      it('reserves once and returns the same order on a completed cart retry', async () => {
        const { cartId, intentId } = await ready();
        wallet.simulateCheckout(intentId);
        const first = await complete(cartId);
        expect(first.status).toBe(200);
        expect(first.data.type).toBe('order');
        const original = await waitForClaim(cartId, first.data.order.id, 'CONFIRMED');
        expect(original).toMatchObject([reservation]);
        const retry = await complete(cartId);
        expect(retry.status).toBe(200);
        expect(retry.data.order.id).toBe(first.data.order.id);
        expect(await claims(cartId)).toEqual(original);
      });

      it('restores the coupon and purchase reservation on failed authorization and accepts a new run on retry', async () => {
        const code = 'PURCHASE-COUPON-AUTH-FAIL';
        await issueCoupon(code);
        const { cartId, collectionId, intentId } = await ready(code);
        wallet.intents.get(intentId)!.status = 'FAILED';
        const failed = await complete(cartId);
        expect(failed.status).toBe(400);
        const previous = await claims(cartId);
        expect(previous).toMatchObject([
          {
            ...reservation,
            status: 'RELEASED',
            release_reason: 'order_creation_failed',
            released_at: expect.any(Date),
          },
        ]);
        expect(await promotionMeta().listGrantsForCustomer(customerId)).toMatchObject([
          { cart_id: null, used_at: null },
        ]);

        wallet.simulateCheckout(await startPayment(collectionId));
        const retry = await complete(cartId);
        expect(retry.status).toBe(200);
        expect(retry.data.type).toBe('order');
        expect(await claims(cartId).where({ status: 'RELEASED' })).toEqual(previous);
        const current = await waitForClaim(cartId, retry.data.order.id, 'CONFIRMED');
        expect(current).toMatchObject([reservation]);
        expect(current[0].attempt_id).not.toBe(previous[0].attempt_id);
        expect(await promotionMeta().listGrantsForCustomer(customerId)).toMatchObject([
          { cart_id: cartId, used_at: expect.any(Date) },
        ]);
      });

      it('releases the new reservation when the last coupon is used by another cart', async () => {
        const code = 'PURCHASE-COUPON-RACE';
        const promotionId = await issueCoupon(code);
        const { cartId, intentId } = await ready(code);
        const another = await create(line('A', 1));
        expect(another.status).toBe(200);
        const otherCartId = another.data.cart.id as string;
        await expect(
          promotionMeta().consumeOneUsableGrantForCart({
            promotion_id: promotionId,
            customer_id: customerId,
            cart_id: otherCartId,
            now: new Date(),
          }),
        ).resolves.toMatchObject({ outcome: 'consumed' });
        wallet.simulateCheckout(intentId);

        const rejected = await complete(cartId);

        expect(rejected.status).toBe(400);
        expect(rejected.data.message).toContain('COUPON_EXPIRED');
        expect(await claims(cartId)).toMatchObject([{ ...reservation, status: 'RELEASED' }]);
        expect(await promotionMeta().listGrantsForCustomer(customerId)).toMatchObject([{ cart_id: otherCartId }]);
      });

      it('releases only the exact operator-approved reservation after checkout and payment failure are proven', async () => {
        const { cartId, collectionId } = await ready();
        const container = getContainer();
        const ledger = container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE);
        const attemptId = 'operator-verified-attempt';
        const { createdClaimIds } = await ledger.consumeBatch({
          cartId,
          attemptId,
          almondUserId,
          masters: [{ masterId: master, lifetimeLimit: 3, quantity: 2 }],
          enforce: true,
        });
        const args = [
          '--mode=release-failed',
          '--apply',
          '--confirm=release-failed-purchase-limit',
          `--cart=${cartId}`,
          `--attempt=${attemptId}`,
          `--claims=${createdClaimIds.join(',')}`,
          '--expected=RESERVED',
          '--evidence=INC-470',
        ];
        const execute = () => maintenance({ args, container });
        const expectReserved = async () => {
          expect(await claims(cartId)).toMatchObject([{ id: createdClaimIds[0], status: 'RESERVED' }]);
        };

        await execute();
        await expectReserved();
        await db()('workflow_execution').insert({
          id: 'wfex_purchase_limit_failed',
          workflow_id: 'complete-cart',
          transaction_id: cartId,
          run_id: attemptId,
          state: 'reverted',
        });
        await execute();
        await expectReserved();

        await db()('payment_session').where({ payment_collection_id: collectionId }).update({ status: 'canceled' });
        const execution = () => db()('workflow_execution').where({ run_id: attemptId });
        for (const state of ['not_started', 'failed']) {
          await execution().update({ state });
          await execute();
          await expectReserved();
        }
        await execution().update({ state: 'reverted' });

        const otherExecution = () => db()('workflow_execution').where({ run_id: 'other-checkout-attempt' });
        await db()('workflow_execution').insert({
          id: 'wfex_another_checkout',
          workflow_id: 'complete-cart',
          transaction_id: `recover:${cartId}`,
          run_id: 'other-checkout-attempt',
          state: 'invoking',
        });
        await execute();
        await expectReserved();
        await otherExecution().update({ state: 'reverted' });

        const locking = container.resolve(Modules.LOCKING);
        const checkoutLock = { ownerId: 'ongoing-checkout' };
        await locking.acquire(cartId, { ...checkoutLock, expire: 20 });
        try {
          await expect(execute()).rejects.toThrow();
          await expectReserved();
        } finally {
          await locking.release(cartId, checkoutLock);
        }

        await maintenance({
          args: args.map((arg) => (arg.startsWith('--claims=') ? '--claims=plc_wrong' : arg)),
          container,
        });
        await expectReserved();
        await db()('cart').where({ id: cartId }).update({ completed_at: new Date() });
        await execute();
        await expectReserved();
        await db()('cart').where({ id: cartId }).update({ completed_at: null });

        await execute();
        expect(await claims(cartId)).toMatchObject([
          { id: createdClaimIds[0], status: 'RELEASED', order_id: null, release_reason: 'operator_verified_failure' },
        ]);
        expect(await ledger.getPurchasedQuantities(almondUserId, [master])).toEqual(new Map([[master, 0]]));
      });

      it('still consumes a coupon when capture fails with enforcement disabled', async () => {
        process.env.PURCHASE_LIMIT_ENFORCED = 'false';
        await project('A', { pimMasterId: master });
        const code = 'PURCHASE-COUPON-CAPTURE-OFF';
        await issueCoupon(code);
        const { cartId, intentId } = await ready(code);
        wallet.simulateCheckout(intentId);

        const result = await complete(cartId);

        expect(result.status).toBe(200);
        expect(result.data.type).toBe('order');
        expect(await claims(cartId)).toHaveLength(0);
        expect(await promotionMeta().listGrantsForCustomer(customerId)).toMatchObject([{ cart_id: cartId }]);

        const page = { through: new Date(), batchSize: 10 };
        expect(await auditPurchaseLimit(page, getContainer())).toMatchObject({ scanned: 1, missing: 1, applied: 0 });
        expect(await claims(cartId)).toHaveLength(0);
        const backfill = () =>
          backfillPurchaseLimit({ ...page, apply: true, confirm: 'backfill-purchase-limit' }, getContainer());
        expect(await backfill()).toMatchObject({ applied: 1 });
        expect(await backfill()).toMatchObject({ applied: 0, already: 1 });
        expect(await auditPurchaseLimit(page, getContainer())).toMatchObject({ already: 1, missing: 0, mismatched: 0 });
        expect(await claims(cartId)).toMatchObject([
          { ...reservation, attempt_id: null, order_id: result.data.order.id },
        ]);
      });

      it('keeps a stale smaller reservation unresolved on placement and full cancellation of a newer OFF checkout', async () => {
        process.env.PURCHASE_LIMIT_ENFORCED = 'false';
        const { cartId, intentId } = await ready();
        await db()('purchase_limit_claim').insert({
          id: 'stale-claim',
          cart_id: cartId,
          master_id: master,
          almond_user_id: almondUserId,
          quantity: 1,
          status: 'RESERVED',
          attempt_id: 'older-attempt',
        });
        wallet.simulateCheckout(intentId);
        const placed = await complete(cartId);
        expect(placed.data.type).toBe('order');
        const orderId = placed.data.order.id;
        // Wait for a full delivery of the real subscriber, independent of event bus scheduling.
        const deliver = (name: string) =>
          handlePurchaseLimitOrder({
            container: getContainer(),
            event: { name, data: { id: orderId } },
            pluginOptions: {},
          });
        await deliver('order.placed');
        const stale = await claims(cartId);
        expect(stale).toMatchObject([{ quantity: 1, status: 'RESERVED', attempt_id: 'older-attempt', order_id: null }]);
        await cancelOrderWorkflow(getContainer()).run({ input: { order_id: orderId, no_notification: true } });
        await deliver('order.canceled');
        expect(await claims(cartId)).toEqual(stale);
        expect(await auditPurchaseLimit({ through: new Date(), batchSize: 10 }, getContainer())).toMatchObject({
          mismatched: 1,
          applied: 0,
        });
      });

      it('releases a matching reservation when full cancellation arrives before confirmation', async () => {
        const { cartId, intentId } = await ready();
        wallet.simulateCheckout(intentId);
        const orderId = (await complete(cartId)).data.order.id;
        await waitForClaim(cartId, orderId, 'CONFIRMED');
        // Model a missing placement delivery without changing the real order or its original lines.
        await claims(cartId).update({ status: 'RESERVED', order_id: null, confirmed_at: null });
        await cancelOrderWorkflow(getContainer()).run({ input: { order_id: orderId, no_notification: true } });
        expect(await waitForClaim(cartId, orderId, 'RELEASED')).toMatchObject([
          { ...reservation, status: 'RELEASED', release_reason: 'order_canceled' },
        ]);
      });

      it('records unlimited purchases even with enforcement disabled', async () => {
        process.env.PURCHASE_LIMIT_ENFORCED = 'false';
        await project('A', { pimMasterId: master, pimPurchaseConstraint: null });
        const { cartId, intentId } = await ready();
        wallet.simulateCheckout(intentId);
        const result = await complete(cartId);
        expect(result.status).toBe(200);
        expect(result.data.type).toBe('order');
        expect(await waitForClaim(cartId, result.data.order.id, 'CONFIRMED')).toMatchObject([reservation]);
      });

      it('keeps all five purchases across assignment, removal and reassignment without a backfill', async () => {
        const setLimit = (limit: number | null) =>
          project('A', {
            pimMasterId: master,
            pimPurchaseConstraint: limit === null ? null : { lifetimeQuantityLimit: limit },
          });
        const buy = async (quantity: number) => {
          const { cartId, intentId } = await ready(undefined, quantity);
          wallet.simulateCheckout(intentId);
          const placed = await complete(cartId);
          expect(placed.data.type).toBe('order');
          expect(await waitForClaim(cartId, placed.data.order.id, 'CONFIRMED')).toMatchObject([
            { ...reservation, quantity },
          ]);
        };

        await setLimit(null);
        await buy(2);
        await setLimit(3);
        await buy(1);
        expectExceeded(await create(line('A', 1)));
        await setLimit(null);
        await buy(2);
        await setLimit(5);
        expectExceeded(await create(line('A', 1)));
        await expectClaimCount(3);
      });

      it('counts unpaid orders immediately and restores them on payment expiry even with enforcement off', async () => {
        const { cartId, intentId } = await ready();
        wallet.intents.get(intentId)!.status = 'AWAITING_DEPOSIT';
        const logger = getContainer().resolve(ContainerRegistrationKeys.LOGGER);
        await handleAwaitingDepositProjection(getContainer(), intentId, 'awaiting-470', logger);
        const { order_id: orderId } = await db()('order_cart').where({ cart_id: cartId }).first();
        expect((await loadOrder(getContainer(), orderId)).metadata.bank_transfer_status).toBe('awaiting_deposit');
        expect(await waitForClaim(cartId, orderId, 'CONFIRMED')).toMatchObject([reservation]);
        expectExceeded(await create(line('A', 2)));

        // Cart metadata can reach the order. It cannot veto release of an actual native reservation.
        const { metadata } = await db()('order').where({ id: orderId }).first('metadata');
        await db()('order')
          .where({ id: orderId })
          .update({ metadata: { ...metadata, source: 'cafe24' } });
        expect(await readOriginalOrderFacts(orderId, getContainer())).toMatchObject({ kind: 'unresolved' });
        process.env.PURCHASE_LIMIT_ENFORCED = 'false';
        wallet.intents.get(intentId)!.status = 'CANCELED';
        await handleCancelProjection(getContainer(), intentId, 'expired-470', logger);
        expect(await waitForClaim(cartId, orderId, 'RELEASED')).toMatchObject([
          { ...reservation, status: 'RELEASED', released_at: expect.any(Date) },
        ]);
        process.env.PURCHASE_LIMIT_ENFORCED = 'true';
        expect((await create(line('A', 3))).status).toBe(200);
        await db()('order').where({ id: orderId }).update({ metadata });
        expect(await readOriginalOrderFacts(orderId, getContainer())).toMatchObject({
          kind: 'eligible',
          facts: { canceledAt: expect.any(Date), masters: [{ masterId: master, quantity: 2 }] },
        });
      });

      it('keeps the original three units after partial cancellation and detects a damaged first version', async () => {
        const { cartId, intentId } = await ready(undefined, 3);
        wallet.simulateCheckout(intentId);
        const orderId = (await complete(cartId)).data.order.id;
        await waitForClaim(cartId, orderId, 'CONFIRMED');
        const order = await loadOrder(getContainer(), orderId);
        await partialCancelOrder(getContainer(), {
          orderId,
          requestId: 'purchase-limit-partial',
          items: [{ itemId: order.items[0].id, quantity: 1 }],
        });
        expect(Number((await loadOrder(getContainer(), orderId)).items[0].quantity)).toBe(2);
        expect(await claims(cartId)).toMatchObject([{ ...reservation, quantity: 3 }]);
        expectExceeded(await create(line('A', 1)));
        const read = () => readOriginalOrderFacts(orderId, getContainer());
        expect(await read()).toMatchObject({
          kind: 'eligible',
          facts: { orderId, cartId, almondUserId, canceledAt: null, masters: [{ masterId: master, quantity: 3 }] },
        });
        await db()('order_item').where({ order_id: orderId, version: 1 }).update({ quantity: 2 });
        expect(await read()).toMatchObject({ kind: 'unresolved' });
      });

      it('distinguishes proven withdrawal from missing customer, source and product mappings', async () => {
        const { cartId, intentId } = await ready();
        wallet.simulateCheckout(intentId);
        const orderId = (await complete(cartId)).data.order.id;
        await waitForClaim(cartId, orderId, 'CONFIRMED');
        const read = () => readOriginalOrderFacts(orderId, getContainer());
        await db()('customer').where({ id: customerId }).update({ metadata: {} });
        expect(await read()).toMatchObject({ kind: 'unresolved' });
        await db()('customer')
          .where({ id: customerId })
          .update({
            deleted_at: new Date(),
            metadata: { almond_user_id: null, withdrawn_at: new Date().toISOString() },
          });
        expect(await read()).toMatchObject({ kind: 'eligible', facts: { almondUserId: null } });
        await db()('product').where({ handle: master }).update({ deleted_at: new Date() });
        expect(await read()).toMatchObject({
          kind: 'eligible',
          facts: { masters: [{ masterId: master, quantity: 2 }] },
        });
        await project('A', { pimMasterId: 'different-master' });
        expect(await read()).toMatchObject({ kind: 'unresolved' });
        await project('A', { pimMasterId: master });
        await db()('order_cart').where({ order_id: orderId }).update({ deleted_at: new Date() });
        expect(await read()).toMatchObject({ kind: 'unresolved' });
        await db()('order')
          .where({ id: orderId })
          .update({ metadata: { source: 'cafe24' } });
        expect(await read()).toMatchObject({ kind: 'excluded' });
      });

      it('resumes a bounded scan at exact PostgreSQL timestamp precision, including tied orders', async () => {
        const through = new Date('2026-01-01T00:00:01Z');
        await db()('order').insert([
          { id: 'scan-b', currency_code: 'krw', created_at: '2026-01-01T00:00:00.123456Z' },
          { id: 'scan-a', currency_code: 'krw', created_at: '2026-01-01T00:00:00.123456Z' },
          { id: 'scan-later', currency_code: 'krw', created_at: '2026-01-01T00:00:01.000001Z' },
        ]);
        const first = await listCandidateOrderIds({ through, batchSize: 1 }, getContainer());
        expect(first.orderIds).toEqual(['scan-a']);
        const next = await listCandidateOrderIds({ through, batchSize: 2, after: first.cursor }, getContainer());
        expect(next.orderIds).toEqual(['scan-b']);
        expect(await listCandidateOrderIds({ through, batchSize: 2, after: next.cursor }, getContainer())).toEqual({
          orderIds: [],
          cursor: null,
        });
      });
    });

    it('uses the real ledger total when creating a cart', async () => {
      await used(2);

      expectExceeded(await create(line('A', 2)));
      expect((await create(line('A', 1))).status).toBe(200);
      await expectClaimCount(1);
    });

    it('adds existing and incoming variants belonging to one Master', async () => {
      const created = await create(line('A', 2));
      expect(created.status).toBe(200);
      const path = `/store/carts/${created.data.cart.id}/line-items`;

      expectExceeded(await post(path, line('B', 2)));
      expect((await post(path, line('B', 1))).status).toBe(200);
      await expectClaimCount(0);
    });

    it('replaces the target quantity and checks updates to one', async () => {
      const created = await create(line('A', 1), line('B', 1));
      expect(created.status).toBe(200);
      const item = created.data.cart.items.find(
        (candidate: { variant_id: string }) => candidate.variant_id === commerce.variants.A,
      );
      const path = `/store/carts/${created.data.cart.id}/line-items/${item.id}`;

      expectExceeded(await post(path, { quantity: 3 }));
      expect((await post(path, { quantity: 2 })).status).toBe(200);

      await used(2);
      expectExceeded(await post(path, { quantity: 1 }));
      await expectClaimCount(1);
    });

    it('runs the welcome rule first and still checks the lifetime limit at quantities one and zero', async () => {
      const created = await create(line('A', 1), line('B', 1));
      expect(created.status).toBe(200);
      const cart = created.data.cart;
      const item = cart.items.find((candidate: { variant_id: string }) => candidate.variant_id === commerce.variants.A);
      const path = `/store/carts/${cart.id}/line-items/${item.id}`;

      // Apply the tag after cart creation so the test only exercises the quantity-change hook.
      const [tag] = await getContainer()
        .resolve(Modules.PRODUCT)
        .createProductTags([{ value: 'welcome-membership' }]);
      const { product_id } = await db()('product_variant').where({ id: commerce.variants.A }).first('product_id');
      await db()('product_tags').insert({ product_id, product_tag_id: tag.id });
      await used(3);

      const rejectedByWelcome = await post(path, { quantity: 2 });
      expect(rejectedByWelcome.status).toBe(400);
      expect(rejectedByWelcome.data.message).toBe('웰컴 멤버십 상품은 1인당 1개 구매 가능합니다.');

      expectExceeded(await post(path, { quantity: 1 }));
      expectExceeded(await post(path, { quantity: 0 }));
      await expectClaimCount(1);
    });

    it('removes a line updated to zero when enforcement is enabled', async () => {
      const created = await create(line('A', 1), line('B', 1));
      expect(created.status).toBe(200);
      const item = created.data.cart.items.find(
        (candidate: { variant_id: string }) => candidate.variant_id === commerce.variants.A,
      );

      const removed = await post(`/store/carts/${created.data.cart.id}/line-items/${item.id}`, { quantity: 0 });
      expect(removed.status).toBe(200);
      expect(removed.data.cart.items.map((row: { variant_id: string }) => row.variant_id)).toEqual([
        commerce.variants.B,
      ]);
      await expectClaimCount(0);
    });

    it('lets the order recovery flow own a cart with an existing reservation', async () => {
      const created = await create(line('A', 1));
      expect(created.status).toBe(200);
      const cartId = created.data.cart.id;

      await db()('purchase_limit_claim').insert({
        id: 'in-progress-purchase-limit-order',
        almond_user_id: almondUserId,
        master_id: master,
        cart_id: cartId,
        attempt_id: 'pending-attempt',
        quantity: 1,
        status: 'RESERVED',
      });

      const result = await post(`/store/carts/${cartId}/line-items`, line('B', 1));
      expect(result.data.message).toContain('PURCHASE_LIMIT_CART_RESERVED');
      const before = await db()('purchase_limit_claim').where({ cart_id: cartId });
      expect(await reportReservations({ through: new Date(), batchSize: 10 }, getContainer())).toMatchObject({
        unresolved: 1,
        rows: [{ cart_id: cartId, attempt_id: 'pending-attempt', live_orders: [] }],
      });
      expect(await db()('purchase_limit_claim').where({ cart_id: cartId })).toEqual(before);
      await expectClaimCount(1);
    });

    it('distinguishes a projected variant with missing product metadata from a manual product', async () => {
      const manual = { variant_id: commerce.variants.C, quantity: 1 };
      expect((await create(manual)).status).toBe(200);

      await project('A', {});
      await db()('product_variant')
        .where({ id: commerce.variants.A })
        .update({
          metadata: { pimVariantId: 'a1000000-0000-4000-8000-000000000003' },
        });

      const unresolved = await create(line('A', 1));
      expect(unresolved.data.message).toContain('PURCHASE_LIMIT_UNRESOLVED');
      await expectClaimCount(0);
    });

    it('allows a disabled flag and explicit unlimited policy but rejects missing policy on a projected product', async () => {
      await used(3);
      process.env.PURCHASE_LIMIT_ENFORCED = 'false';
      expect((await create(line('A', 4))).status).toBe(200);

      process.env.PURCHASE_LIMIT_ENFORCED = 'true';
      await project('A', { pimMasterId: master });
      const invalid = await create(line('A', 4));
      expect(invalid.status).toBeGreaterThanOrEqual(400);
      expect(invalid.status).toBeLessThan(500);
      expect(invalid.data.message).toContain('PURCHASE_LIMIT_UNRESOLVED');

      await project('A', { pimMasterId: master, pimPurchaseConstraint: null });
      expect((await create(line('A', 4))).status).toBe(200);
      await expectClaimCount(1);
    });
  },
});
