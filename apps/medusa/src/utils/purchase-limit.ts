import type { MasterQuantity } from '../modules/purchase-limit/service';
import { isRecord } from './membership-filter';

export class UnresolvedPurchaseLimitError extends Error {
  name = 'UnresolvedPurchaseLimitError';
}

function isIdentifier(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value === value.trim();
}

export function isPimProduct(productMetadata: unknown, variantMetadata: unknown): boolean {
  const hasPimProduct =
    isRecord(productMetadata) &&
    ['pimMasterId', 'pimVersionId', 'pimVersion', 'pimPurchaseConstraint'].some((key) => key in productMetadata);
  const hasPimVariant = isRecord(variantMetadata) && 'pimVariantId' in variantMetadata;
  return hasPimProduct || hasPimVariant;
}

export function readPurchaseLimitMeta(metadata: unknown): Omit<MasterQuantity, 'quantity'> {
  if (!isRecord(metadata) || !isIdentifier(metadata.pimMasterId)) {
    throw new UnresolvedPurchaseLimitError('Missing PIM Master ID');
  }

  const constraint = metadata.pimPurchaseConstraint;
  const lifetimeLimit =
    constraint === null ? null : isRecord(constraint) ? constraint.lifetimeQuantityLimit : undefined;

  if (
    lifetimeLimit !== null &&
    (typeof lifetimeLimit !== 'number' || !Number.isSafeInteger(lifetimeLimit) || lifetimeLimit <= 0)
  ) {
    throw new UnresolvedPurchaseLimitError('Invalid or missing lifetime quantity limit');
  }

  return { masterId: metadata.pimMasterId, lifetimeLimit };
}

export function aggregateMasterQuantities(lines: readonly MasterQuantity[]): MasterQuantity[] {
  const totals = new Map<string, MasterQuantity>();

  for (const line of lines) {
    const previous = totals.get(line.masterId);

    if (previous && previous.lifetimeLimit !== line.lifetimeLimit) {
      throw new UnresolvedPurchaseLimitError('Conflicting lifetime quantity limits for a PIM Master');
    }

    const quantity = (previous?.quantity ?? 0) + line.quantity;

    if (!Number.isSafeInteger(line.quantity) || line.quantity <= 0 || !Number.isSafeInteger(quantity)) {
      throw new UnresolvedPurchaseLimitError('Invalid or overflowing purchase quantity');
    }

    totals.set(line.masterId, { ...line, quantity });
  }

  return [...totals.values()];
}

export function isWithdrawnCustomer(customer: { metadata?: unknown } | null | undefined): boolean {
  const metadata = customer?.metadata;

  return (
    isRecord(metadata) &&
    metadata.almond_user_id === null &&
    typeof metadata.withdrawn_at === 'string' &&
    Number.isFinite(Date.parse(metadata.withdrawn_at))
  );
}

export function readAlmondUserId(customer: { metadata?: unknown } | null | undefined): string | null {
  const metadata = customer?.metadata;

  if (!isRecord(metadata) || metadata.withdrawn_at != null || !isIdentifier(metadata.almond_user_id)) {
    return null;
  }

  return metadata.almond_user_id;
}

export function isPurchaseLimitEnforced(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.PURCHASE_LIMIT_ENFORCED === 'true';
}
