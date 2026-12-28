import { register } from 'prom-client';
import type { MedusaContainer } from '@medusajs/framework/types';
import { ContainerRegistrationKeys } from '@medusajs/framework/utils';
import { completeCartWorkflow } from '@medusajs/medusa/core-flows';
import { PURCHASE_LIMIT_MODULE } from '../../../../modules/purchase-limit';
import { PROMOTION_META_MODULE } from '../../../../modules/promotion-meta';
import {
  aggregateMasterQuantities,
  isPurchaseLimitEnforced,
  readAlmondUserId,
  readPurchaseLimitMeta,
  UnresolvedPurchaseLimitError,
} from '../../../../utils/purchase-limit';
import { restoreConsumedCouponGrants, type ConsumedCouponGrants } from '../consume-coupon-grants';
import {
  reservePurchaseLimitsForCart,
  restoreCompleteCartCompensation,
  validatePurchaseLimitsForCart,
} from '../purchase-limit';

const limited = { masterId: 'limited', lifetimeLimit: 3, quantity: 2 };
const unlimited = { masterId: 'unlimited', lifetimeLimit: null, quantity: 4 };

describe('cart purchase limit precheck', () => {
  it('queries only limited Masters and accepts exactly the limit', async () => {
    const getPurchasedQuantities = jest.fn().mockResolvedValue(new Map([['limited', 1]]));

    await expect(
      validatePurchaseLimitsForCart(
        { almondUserId: 'almond-id', masters: [limited, unlimited] },
        { getPurchasedQuantities },
      ),
    ).resolves.toBeUndefined();
    expect(getPurchasedQuantities).toHaveBeenCalledWith('almond-id', ['limited']);
  });

  it('rejects a cart that would exceed the limit including existing purchases', async () => {
    const getPurchasedQuantities = jest.fn().mockResolvedValue(new Map([['limited', 2]]));

    await expect(
      validatePurchaseLimitsForCart({ almondUserId: 'almond-id', masters: [limited] }, { getPurchasedQuantities }),
    ).rejects.toThrow('PURCHASE_LIMIT_EXCEEDED');
  });

  it('requires a mapped customer for limited items only', async () => {
    const getPurchasedQuantities = jest.fn();

    await expect(
      validatePurchaseLimitsForCart({ almondUserId: null, masters: [unlimited] }, { getPurchasedQuantities }),
    ).resolves.toBeUndefined();
    await expect(
      validatePurchaseLimitsForCart({ almondUserId: null, masters: [limited] }, { getPurchasedQuantities }),
    ).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
    expect(getPurchasedQuantities).not.toHaveBeenCalled();
  });
});

describe('checkout purchase limit', () => {
  const cart = {
    id: 'cart',
    customer: { metadata: { almond_user_id: 'almond-id' } },
    items: [
      {
        quantity: 2,
        variant_id: 'variant-a',
        variant: {
          id: 'variant-a',
          product: { metadata: { pimMasterId: 'master', pimPurchaseConstraint: null } },
        },
      },
      {
        quantity: 1,
        variant_id: 'variant-b',
        variant: {
          id: 'variant-b',
          product: { metadata: { pimMasterId: 'master', pimPurchaseConstraint: null } },
        },
      },
    ],
  };
  const checkoutCart = { ...cart, projectedItems: cart.items };
  const purchase = { cartId: 'cart', attemptId: 'run', createdClaimIds: ['claim'] };
  const coupon = { cart_id: 'cart', grant_ids: ['grant'] };

  const fixture = () => {
    const consumeBatch = jest.fn().mockResolvedValue({
      outcome: 'reserved',
      createdClaimIds: ['claim'],
      claimIds: ['claim'],
    });
    const releaseFailedAttempt = jest.fn().mockResolvedValue(undefined);
    const restoreGrants = jest.fn().mockResolvedValue(1);
    const promotionMeta = {
      restoreGrants,
      listGrantsForCustomer: jest.fn().mockResolvedValue([]),
      getByPromotionId: jest.fn().mockResolvedValue({ visibility: 'public' }),
      consumeOneUsableGrantForCart: jest.fn().mockResolvedValue({ outcome: 'consumed', grant_id: 'grant' }),
    };
    const warn = jest.fn();
    const graph = jest.fn();
    const resolve = jest.fn((key) => {
      if (key === PURCHASE_LIMIT_MODULE) return { consumeBatch, releaseFailedAttempt };
      if (key === PROMOTION_META_MODULE) return promotionMeta;
      if (key === ContainerRegistrationKeys.LOGGER) return { warn };
      if (key === ContainerRegistrationKeys.QUERY) return { graph };
      throw new Error('Unexpected dependency');
    });
    const container = { resolve } as unknown as MedusaContainer;
    return { container, consumeBatch, releaseFailedAttempt, restoreGrants, warn, graph };
  };

  const originalFlag = process.env.PURCHASE_LIMIT_ENFORCED;
  beforeEach(() => {
    process.env.PURCHASE_LIMIT_ENFORCED = 'true';
  });
  afterEach(() => {
    if (originalFlag === undefined) delete process.env.PURCHASE_LIMIT_ENFORCED;
    else process.env.PURCHASE_LIMIT_ENFORCED = originalFlag;
  });

  it('reserves all target quantities with the workflow run ID while enforcement is off', async () => {
    process.env.PURCHASE_LIMIT_ENFORCED = 'false';
    const { container, consumeBatch } = fixture();

    await expect(reservePurchaseLimitsForCart(checkoutCart, 'run', container)).resolves.toEqual(purchase);
    expect(consumeBatch).toHaveBeenCalledWith({
      cartId: 'cart',
      attemptId: 'run',
      almondUserId: 'almond-id',
      enforce: false,
      masters: [{ masterId: 'master', lifetimeLimit: null, quantity: 3 }],
    });
  });

  it('reserves the checkout snapshot quantity using the fetched variant only for product metadata', async () => {
    const { container, consumeBatch } = fixture();
    const projected = cart.items[0];
    const snapshot = {
      ...cart,
      items: [{ quantity: 4, variant_id: projected.variant_id }],
      projectedItems: [{ ...projected, quantity: 1 }],
    };

    await expect(reservePurchaseLimitsForCart(snapshot, 'run', container)).resolves.toEqual(purchase);
    expect(consumeBatch).toHaveBeenCalledWith(
      expect.objectContaining({ masters: [{ masterId: 'master', lifetimeLimit: null, quantity: 4 }] }),
    );
  });

  it('requires a workflow run ID for a target cart and never substitutes the cart ID', async () => {
    const { container, consumeBatch } = fixture();

    await expect(reservePurchaseLimitsForCart(checkoutCart, undefined, container)).rejects.toThrow(
      'PURCHASE_LIMIT_UNRESOLVED',
    );
    expect(consumeBatch).not.toHaveBeenCalled();
  });

  it('does not include a replayed reservation in the new compensation payload', async () => {
    const { container, consumeBatch } = fixture();
    consumeBatch.mockResolvedValue({ outcome: 'already-reserved', createdClaimIds: [], claimIds: ['older'] });

    await expect(reservePurchaseLimitsForCart(checkoutCart, 'run', container)).resolves.toBeUndefined();
  });

  it('reports capture failures in OFF mode and masks unexpected failures in ON mode', async () => {
    const { container, consumeBatch, warn } = fixture();
    consumeBatch.mockRejectedValue(new Error('private database details'));

    await expect(reservePurchaseLimitsForCart(checkoutCart, 'run', container)).rejects.toThrow(
      'PURCHASE_LIMIT_UNRESOLVED',
    );

    process.env.PURCHASE_LIMIT_ENFORCED = 'false';
    await expect(reservePurchaseLimitsForCart(checkoutCart, 'run', container)).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('cart'));
    expect(warn.mock.calls.flat().join(' ')).not.toContain('private database details');
    await expect(register.getSingleMetricAsString('purchase_limit_checkout_duration_seconds')).resolves.toContain(
      'purchase_limit_checkout_duration_seconds_count{mode="record",outcome="unresolved"} 1',
    );
  });

  it.each(['missing', 'dangling'])('rejects a completion timestamp with a %s order link', async (link) => {
    const { container, consumeBatch, graph } = fixture();
    graph.mockResolvedValueOnce({ data: link === 'missing' ? [] : [{ order_id: 'order' }] });
    graph.mockResolvedValueOnce({ data: [] });

    await expect(
      reservePurchaseLimitsForCart({ ...checkoutCart, completedAt: new Date() }, 'run', container),
    ).rejects.toThrow('PURCHASE_LIMIT_UNRESOLVED');
    expect(consumeBatch).not.toHaveBeenCalled();
  });

  it('lets the original coupon restorer read the compensation produced by the checkout hook', async () => {
    const { container, graph, restoreGrants, releaseFailedAttempt } = fixture();
    graph
      .mockResolvedValueOnce({ data: [{ promotions: [{ id: 'promotion' }] }] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [{ items: cart.items }] });

    const registerValidate = jest.spyOn(completeCartWorkflow.hooks, 'validate').mockImplementation(() => undefined);
    try {
      jest.requireActual('../complete-cart');
      const [[invoke]] = registerValidate.mock.calls;
      const hookCart = { ...cart, email: 'customer@example.test', customer: { ...cart.customer, id: 'customer' } };
      const result = await invoke(
        { cart: hookCart } as Parameters<typeof invoke>[0],
        { container, runId: 'run' } as Parameters<typeof invoke>[1],
      );
      const compensation = result?.compensateInput as ConsumedCouponGrants;

      await expect(restoreConsumedCouponGrants({ restoreGrants }, compensation)).resolves.toBe(1);
      expect(restoreGrants).toHaveBeenCalledWith(coupon.grant_ids);
      expect(releaseFailedAttempt).not.toHaveBeenCalled();
      expect(compensation).toEqual({ ...coupon, purchase });
    } finally {
      registerValidate.mockRestore();
    }
  });

  it('restores coupons and releases the purchase reservation from the flat compensation payload', async () => {
    const { container, restoreGrants, releaseFailedAttempt } = fixture();
    const compensation = { ...coupon, purchase };

    await restoreCompleteCartCompensation(compensation, container);

    expect(restoreGrants).toHaveBeenCalledWith(coupon.grant_ids);
    expect(releaseFailedAttempt).toHaveBeenCalledWith(purchase);
  });

  it('restores coupon-only compensation persisted before the purchase hook was added', async () => {
    const { container, restoreGrants, releaseFailedAttempt } = fixture();

    await restoreCompleteCartCompensation(coupon, container);

    expect(restoreGrants).toHaveBeenCalledWith(coupon.grant_ids);
    expect(releaseFailedAttempt).not.toHaveBeenCalled();
  });

  it.each(['coupon', 'purchase'])('attempts both restorations when %s restoration rejects', async (failing) => {
    const { container, restoreGrants, releaseFailedAttempt } = fixture();
    const error = new Error('restoration failed');
    (failing === 'coupon' ? restoreGrants : releaseFailedAttempt).mockRejectedValue(error);

    await expect(restoreCompleteCartCompensation({ coupon, purchase }, container)).rejects.toThrow(error.message);
    expect(restoreGrants).toHaveBeenCalledWith(coupon.grant_ids);
    expect(releaseFailedAttempt).toHaveBeenCalledWith(purchase);
    if (failing === 'purchase') {
      await expect(register.getSingleMetricAsString('purchase_limit_compensation_failures_total')).resolves.toContain(
        'purchase_limit_compensation_failures_total 1',
      );
    }
  });
});

describe('purchase limit metadata', () => {
  it('sums variants for the same Master and keeps different Masters separate', () => {
    const a = readPurchaseLimitMeta({ pimMasterId: 'master-a', pimVersionId: 'old', pimPurchaseConstraint: null });
    const b = readPurchaseLimitMeta({ pimMasterId: 'master-a', pimVersionId: 'new', pimPurchaseConstraint: null });

    expect(
      aggregateMasterQuantities([
        { ...a, quantity: 2 },
        { ...b, quantity: 1 },
        { masterId: 'master-b', lifetimeLimit: 3, quantity: 1 },
      ]),
    ).toEqual([
      { masterId: 'master-a', lifetimeLimit: null, quantity: 3 },
      { masterId: 'master-b', lifetimeLimit: 3, quantity: 1 },
    ]);
  });

  it.each([null, { requiresMembership: true, lifetimeQuantityLimit: null }])(
    'recognizes an explicit unlimited policy (%j)',
    (pimPurchaseConstraint) => {
      expect(readPurchaseLimitMeta({ pimMasterId: 'master-a', pimPurchaseConstraint })).toEqual({
        masterId: 'master-a',
        lifetimeLimit: null,
      });
    },
  );

  it('reads the mapped positive integer limit', () => {
    expect(
      readPurchaseLimitMeta({
        pimMasterId: 'master-a',
        pimPurchaseConstraint: { lifetimeQuantityLimit: 3 },
      }),
    ).toEqual({ masterId: 'master-a', lifetimeLimit: 3 });
  });

  it.each([
    null,
    {},
    { pimMasterId: 'master-a' },
    { pimMasterId: ' ', pimPurchaseConstraint: null },
    { pimMasterId: 'master-a', pimPurchaseConstraint: {} },
    ...['3', 0, -1, 1.5, Infinity, Number.MAX_SAFE_INTEGER + 1].map((lifetimeQuantityLimit) => ({
      pimMasterId: 'master-a',
      pimPurchaseConstraint: { lifetimeQuantityLimit },
    })),
  ])('reports unresolved or malformed policy (%j)', (metadata) => {
    expect(() => readPurchaseLimitMeta(metadata)).toThrow(UnresolvedPurchaseLimitError);
  });

  it('rejects conflicting limits for one Master', () => {
    expect(() =>
      aggregateMasterQuantities([
        { masterId: 'a', quantity: 1, lifetimeLimit: null },
        { masterId: 'a', quantity: 2, lifetimeLimit: 3 },
      ]),
    ).toThrow(UnresolvedPurchaseLimitError);
  });

  it.each([[0], [-1], [1.5], [Number.MAX_SAFE_INTEGER + 1], [Number.MAX_SAFE_INTEGER, 1]])(
    'rejects invalid or overflowing quantities (%j)',
    (...quantities) => {
      expect(() =>
        aggregateMasterQuantities(
          quantities.map((quantity) => ({
            masterId: 'a',
            quantity,
            lifetimeLimit: null,
          })),
        ),
      ).toThrow(UnresolvedPurchaseLimitError);
    },
  );

  it('accepts only the mapped Almond identity', () => {
    const internalCustomer = { id: 'cus_123', metadata: { email: 'member@example.test' } };
    expect(readAlmondUserId(internalCustomer)).toBeNull();
    expect(readAlmondUserId({ metadata: { almond_user_id: ' ' } })).toBeNull();
    expect(readAlmondUserId({ metadata: { almond_user_id: 'almond-123', withdrawn_at: '2026-12-24' } })).toBeNull();
    expect(readAlmondUserId({ metadata: { almond_user_id: 'almond-123' } })).toBe('almond-123');
  });

  it('requires the literal true flag', () => {
    expect(isPurchaseLimitEnforced({})).toBe(false);
    expect(isPurchaseLimitEnforced({ PURCHASE_LIMIT_ENFORCED: 'TRUE' })).toBe(false);
    expect(isPurchaseLimitEnforced({ PURCHASE_LIMIT_ENFORCED: 'true' })).toBe(true);
  });
});
