import type {
  BigNumberInput,
  ICartModuleService,
  ICustomerModuleService,
  IProductModuleService,
  MedusaContainer,
} from '@medusajs/framework/types';
import { ContainerRegistrationKeys, MathBN, MedusaError, Modules } from '@medusajs/framework/utils';
import { Counter, Histogram } from 'prom-client';
import { PURCHASE_LIMIT_MODULE } from '../../../modules/purchase-limit';
import { isRetryableLedgerError } from '../../../modules/purchase-limit/locks';
import type {
  CompensationInput,
  default as PurchaseLimitModuleService,
  MasterQuantity,
} from '../../../modules/purchase-limit/service';
import { PROMOTION_META_MODULE } from '../../../modules/promotion-meta';
import type PromotionMetaModuleService from '../../../modules/promotion-meta/service';
import {
  aggregateMasterQuantities,
  isPimProduct,
  isPurchaseLimitEnforced,
  readAlmondUserId,
  readPurchaseLimitMeta,
  UnresolvedPurchaseLimitError,
} from '../../../utils/purchase-limit';
import { restoreConsumedCouponGrants, type ConsumedCouponGrants } from './consume-coupon-grants';

type CartLine = { id?: string; variant_id?: string | null; quantity: BigNumberInput };
type Variant = { id: string; metadata?: unknown; product?: { metadata?: unknown } | null };
type CartChange =
  | { kind: 'append'; cartId?: string; customerId?: string; items: readonly CartLine[]; variants: readonly Variant[] }
  | { kind: 'replace'; cartId: string; itemId: string; quantity: BigNumberInput };

export async function validatePurchaseLimitsForCart(
  { almondUserId, masters }: { almondUserId: string | null; masters: readonly MasterQuantity[] },
  service: Pick<PurchaseLimitModuleService, 'getPurchasedQuantities'>,
): Promise<void> {
  const limited = masters.filter(
    (master): master is MasterQuantity & { lifetimeLimit: number } => master.lifetimeLimit !== null,
  );

  if (!limited.length) return;

  if (!almondUserId) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'PURCHASE_LIMIT_UNRESOLVED');
  }

  const purchased = await service.getPurchasedQuantities(
    almondUserId,
    limited.map(({ masterId }) => masterId),
  );

  for (const { masterId, quantity, lifetimeLimit } of limited) {
    if ((purchased.get(masterId) ?? 0) > lifetimeLimit - quantity) {
      throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'PURCHASE_LIMIT_EXCEEDED');
    }
  }
}

function buildProspectiveCartMasterQuantities(
  lines: readonly CartLine[],
  variants: ReadonlyMap<string, Variant>,
): MasterQuantity[] {
  const targetLines: MasterQuantity[] = [];

  for (const line of lines) {
    if (!line.variant_id) continue;

    const variant = variants.get(line.variant_id);
    if (!variant?.product) throw new UnresolvedPurchaseLimitError('Cart product was not resolved');

    const { metadata } = variant.product;
    if (!isPimProduct(metadata, variant.metadata)) continue;

    const quantity = MathBN.convert(line.quantity);
    if (!quantity.isInteger()) throw new UnresolvedPurchaseLimitError('Cart quantity must be a whole number');

    targetLines.push({ ...readPurchaseLimitMeta(metadata), quantity: quantity.toNumber() });
  }

  return aggregateMasterQuantities(targetLines);
}

export async function assertCartPurchaseLimits(change: CartChange, container: MedusaContainer): Promise<void> {
  if (!isPurchaseLimitEnforced()) return;

  const service = container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE);
  const cart = change.cartId
    ? await container.resolve<ICartModuleService>(Modules.CART).retrieveCart(change.cartId, {
        select: ['customer_id'],
        relations: ['items'],
      })
    : null;

  if (change.cartId && (await service.hasReservedClaimsForCart(change.cartId))) {
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'PURCHASE_LIMIT_CART_RESERVED');
  }

  const existing = cart?.items ?? [];
  const lines =
    change.kind === 'append'
      ? [...existing, ...change.items]
      : existing.flatMap((item) => {
          if (item.id !== change.itemId) return [item];
          // Medusa의 수량 0 갱신은 해당 라인 삭제다.
          return MathBN.eq(change.quantity, 0) ? [] : [{ ...item, quantity: change.quantity }];
        });
  const variants = new Map(change.kind === 'append' ? change.variants.map((variant) => [variant.id, variant]) : []);
  const missingIds = [
    ...new Set(lines.flatMap(({ variant_id }) => (variant_id && !variants.has(variant_id) ? [variant_id] : []))),
  ];

  if (missingIds.length) {
    const additional = await container
      .resolve<IProductModuleService>(Modules.PRODUCT)
      .listProductVariants({ id: missingIds }, { relations: ['product'], take: missingIds.length });
    for (const variant of additional) variants.set(variant.id, variant);
  }

  let masters: MasterQuantity[];
  try {
    masters = buildProspectiveCartMasterQuantities(lines, variants);
  } catch (error) {
    if (!(error instanceof UnresolvedPurchaseLimitError)) throw error;
    throw new MedusaError(MedusaError.Types.NOT_ALLOWED, 'PURCHASE_LIMIT_UNRESOLVED');
  }

  if (!masters.some(({ lifetimeLimit }) => lifetimeLimit !== null)) return;

  const customerId = cart ? cart.customer_id : change.kind === 'append' ? change.customerId : null;
  const customer = customerId
    ? await container
        .resolve<ICustomerModuleService>(Modules.CUSTOMER)
        .retrieveCustomer(customerId, { select: ['metadata'] })
    : null;

  await validatePurchaseLimitsForCart({ almondUserId: readAlmondUserId(customer), masters }, service);
}

const checkoutDuration = new Histogram({
  name: 'purchase_limit_checkout_duration_seconds',
  help: 'Duration and outcome of checkout purchase history capture',
  labelNames: ['mode', 'outcome'] as const,
});

const compensationFailures = new Counter({
  name: 'purchase_limit_compensation_failures_total',
  help: 'Purchase claim compensation operations that failed',
});

type CheckoutCart = {
  id: string;
  completedAt?: Date | string | null;
  customer?: { metadata?: unknown } | null;
  items?: readonly CartLine[];
  projectedItems?: readonly { variant?: Variant | null }[];
};

export type CompleteCartCompensation = ConsumedCouponGrants & { purchase?: CompensationInput };

export async function reservePurchaseLimitsForCart(
  cart: CheckoutCart,
  runId: string | undefined,
  container: MedusaContainer,
): Promise<CompensationInput | undefined> {
  const enforce = isPurchaseLimitEnforced();
  const observe = checkoutDuration.startTimer({ mode: enforce ? 'enforce' : 'record' });
  let outcome = 'skipped';

  try {
    if (cart.completedAt) {
      // A completion timestamp alone is insufficient evidence of a linked order.
      const query = container.resolve(ContainerRegistrationKeys.QUERY);
      const { data: links } = await query.graph({
        entity: 'order_cart',
        fields: ['order_id'],
        filters: { cart_id: cart.id },
      });
      if (links.length !== 1 || !links[0].order_id) throw new UnresolvedPurchaseLimitError('Order link missing');
      const { data: orders } = await query.graph({
        entity: 'order',
        fields: ['id'],
        filters: { id: links[0].order_id },
      });
      if (orders.length !== 1) throw new UnresolvedPurchaseLimitError('Linked order missing');
      return;
    }

    if (!cart.items || !cart.projectedItems) throw new UnresolvedPurchaseLimitError('Checkout items missing');

    // The core workflow builds the order from cart.items. Use the separate query only for metadata.
    const variants = new Map(
      cart.projectedItems.flatMap(({ variant }) => (variant ? [[variant.id, variant] as const] : [])),
    );
    const masters = buildProspectiveCartMasterQuantities(cart.items, variants);
    if (!masters.length) return;

    const almondUserId = readAlmondUserId(cart.customer);
    if (!almondUserId || !runId?.trim()) {
      throw new UnresolvedPurchaseLimitError('Checkout customer or workflow run missing');
    }

    const service = container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE);
    const result = await service.consumeBatch({
      cartId: cart.id,
      attemptId: runId,
      almondUserId,
      masters,
      enforce,
    });
    outcome = result.outcome;
    if (result.createdClaimIds.length) {
      return { cartId: cart.id, attemptId: runId, createdClaimIds: result.createdClaimIds };
    }
  } catch (error) {
    const code =
      error instanceof MedusaError &&
      ['PURCHASE_LIMIT_CONFLICT', 'PURCHASE_LIMIT_EXCEEDED', 'PURCHASE_LIMIT_UNRESOLVED'].includes(error.message)
        ? error.message
        : 'PURCHASE_LIMIT_UNRESOLVED';

    outcome = isRetryableLedgerError(error) ? 'retryable' : code.slice('PURCHASE_LIMIT_'.length).toLowerCase();
    if (enforce) throw new MedusaError(MedusaError.Types.NOT_ALLOWED, code);

    // The order audit can find a missing capture by cart ID while enforcement is off.
    container
      .resolve(ContainerRegistrationKeys.LOGGER)
      .warn(`[purchase-limit] Capture failed for cart ${cart.id}: ${code}`);
  } finally {
    observe({ outcome });
  }
}

export async function restorePurchaseLimitClaims(
  purchase: CompensationInput | undefined,
  container: MedusaContainer,
): Promise<void> {
  if (!purchase) return;
  try {
    await container.resolve<PurchaseLimitModuleService>(PURCHASE_LIMIT_MODULE).releaseFailedAttempt(purchase);
  } catch (error) {
    compensationFailures.inc();
    throw error;
  }
}

export async function restoreCompleteCartCompensation(
  compensation: CompleteCartCompensation | { coupon: ConsumedCouponGrants; purchase: CompensationInput } | undefined,
  container: MedusaContainer,
): Promise<void> {
  if (!compensation) return;

  // Also accept the nested payload from runs started before flattening the compensation data.
  const coupon = 'coupon' in compensation ? compensation.coupon : compensation;
  const { purchase } = compensation;
  const restoreCoupons = async () =>
    restoreConsumedCouponGrants(container.resolve<PromotionMetaModuleService>(PROMOTION_META_MODULE), coupon);

  const results = await Promise.allSettled([restoreCoupons(), restorePurchaseLimitClaims(purchase, container)]);
  const failures = results.filter((result): result is PromiseRejectedResult => result.status === 'rejected');
  if (failures.length === 1) throw failures[0].reason;
  if (failures.length > 1)
    throw new AggregateError(
      failures.map(({ reason }) => reason),
      'Checkout compensation failed',
    );
}
