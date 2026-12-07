import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from '@medusajs/framework/http';
import {
  isMembershipPriceHiddenProduct,
  isRecord,
  resolveMemberState,
  sanitizeMembershipPriceMetadata,
  type MembershipProduct,
} from '../../../../utils/membership-filter';

/** Keep the cart and its prices intact while removing member-only metadata from a guest response. */
export function transformStoreCartPayload(payload: unknown): unknown {
  if (!isRecord(payload) || !isRecord(payload.cart) || !Array.isArray(payload.cart.items)) {
    return payload;
  }

  const items = payload.cart.items.map((item) => {
    if (!isRecord(item)) {
      return item;
    }

    const product = isRecord(item.product) ? (item.product as MembershipProduct) : null;
    // A custom fields query can omit product.metadata while retaining variant.metadata.
    // Without the visibility flag, hide the price keys rather than disclose them.
    const hidePrice = !product || !isRecord(product.metadata) || isMembershipPriceHiddenProduct(product);
    if (!hidePrice) {
      return item;
    }

    let changed = false;
    const next = { ...item };

    if (isRecord(item.variant) && isRecord(item.variant.metadata)) {
      next.variant = {
        ...item.variant,
        metadata: sanitizeMembershipPriceMetadata(item.variant.metadata),
      };
      changed = true;
    }

    if (product && (isRecord(product.metadata) || Array.isArray(product.variants))) {
      next.product = {
        ...product,
        ...(isRecord(product.metadata) ? { metadata: sanitizeMembershipPriceMetadata(product.metadata) } : {}),
        ...(Array.isArray(product.variants)
          ? {
              variants: product.variants.map((variant) =>
                isRecord(variant) && isRecord(variant.metadata)
                  ? { ...variant, metadata: sanitizeMembershipPriceMetadata(variant.metadata) }
                  : variant,
              ),
            }
          : {}),
      };
      changed = true;
    }

    return changed ? next : item;
  });

  return { ...payload, cart: { ...payload.cart, items } };
}

export const cartMembershipPriceVisibilityMiddleware = async (
  req: AuthenticatedMedusaRequest,
  res: MedusaResponse,
  next: MedusaNextFunction,
) => {
  const { isMember } = await resolveMemberState(req);
  if (isMember) {
    next();
    return;
  }

  const originalJson = res.json.bind(res);
  res.json = (body: unknown) => originalJson(transformStoreCartPayload(body));

  next();
};
