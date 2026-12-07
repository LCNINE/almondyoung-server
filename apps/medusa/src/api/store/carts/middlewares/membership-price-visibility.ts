import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from '@medusajs/framework/http';
import {
  isMembershipPriceHiddenProduct,
  isRecord,
  resolveMemberState,
  sanitizeMembershipPriceMetadata,
  type MembershipProduct,
} from '../../../../utils/membership-filter';

function sanitizeProduct(product: MembershipProduct): MembershipProduct {
  return {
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
}

/** Keep the cart and its prices intact while removing member-only metadata from a guest response. */
export function transformStoreCartPayload(payload: unknown): unknown {
  if (!isRecord(payload) || !isRecord(payload.cart) || !Array.isArray(payload.cart.items)) {
    return payload;
  }

  const items = payload.cart.items.map((item) => {
    if (!isRecord(item)) {
      return item;
    }

    const variant = isRecord(item.variant) ? item.variant : null;
    const lineProduct = isRecord(item.product) ? (item.product as MembershipProduct) : null;
    const variantProduct = isRecord(variant?.product) ? (variant.product as MembershipProduct) : null;
    const products = [lineProduct, variantProduct].filter((product): product is MembershipProduct => product !== null);
    // A custom fields query can omit product.metadata while retaining variant.metadata.
    // Without the visibility flag, hide the price keys rather than disclose them.
    const hidePrice =
      products.length === 0 ||
      products.some((product) => !isRecord(product.metadata) || isMembershipPriceHiddenProduct(product));
    if (!hidePrice) {
      return item;
    }

    let changed = false;
    const next = { ...item };

    if (variant && (isRecord(variant.metadata) || isRecord(variant.product))) {
      next.variant = {
        ...variant,
        ...(isRecord(variant.metadata) ? { metadata: sanitizeMembershipPriceMetadata(variant.metadata) } : {}),
        ...(isRecord(variant.product) ? { product: sanitizeProduct(variant.product as MembershipProduct) } : {}),
      };
      changed = true;
    }

    if (lineProduct && (isRecord(lineProduct.metadata) || Array.isArray(lineProduct.variants))) {
      next.product = sanitizeProduct(lineProduct);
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
