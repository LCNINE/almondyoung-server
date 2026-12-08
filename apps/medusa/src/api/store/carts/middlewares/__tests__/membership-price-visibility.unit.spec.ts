import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from '@medusajs/framework/http';
import { resolveMemberState } from '../../../../../utils/membership-filter';
import { cartMembershipPriceVisibilityMiddleware, transformStoreCartPayload } from '../membership-price-visibility';

jest.mock('../../../../../utils/membership-filter', () => ({
  ...jest.requireActual('../../../../../utils/membership-filter'),
  resolveMemberState: jest.fn(),
}));

const memberPrice = {
  membershipPrice: 1200,
  membership_price: 1200,
  membershipprice: 1200,
  membershipTieredPrices: [{ quantity: 2, price: 1000 }],
  publicLabel: 'shown',
};

describe('guest cart membership price response', () => {
  it('removes all member price keys from a hidden product without changing totals or source objects', () => {
    const payload = {
      cart: {
        total: 2500,
        items: [
          {
            id: 'hidden-line',
            unit_price: 2500,
            product: {
              metadata: { hideMembershipPriceForNonMembers: true, ...memberPrice },
              variants: [{ metadata: memberPrice }],
            },
            variant: { metadata: memberPrice },
          },
          {
            id: 'public-line',
            product: { metadata: { hideMembershipPriceForNonMembers: false } },
            variant: { metadata: memberPrice },
          },
        ],
      },
    };

    const result = transformStoreCartPayload(payload) as typeof payload;

    expect(result.cart.total).toBe(2500);
    expect(result.cart.items[0].unit_price).toBe(2500);
    expect(result.cart.items[0].variant.metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[0].product.variants?.[0].metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[0].product.metadata).toEqual({
      hideMembershipPriceForNonMembers: true,
      publicLabel: 'shown',
    });
    expect(result.cart.items[1].variant.metadata).toBe(memberPrice);
    expect(payload.cart.items[0].variant.metadata).toBe(memberPrice);
  });

  it('fails closed when fields omit the product visibility flag', () => {
    const payload = {
      cart: {
        items: [{ product: { id: 'p1' }, variant: { metadata: memberPrice } }, { variant: { metadata: memberPrice } }],
      },
    };

    const result = transformStoreCartPayload(payload) as typeof payload;

    expect(result.cart.items[0].variant.metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[1].variant.metadata).toEqual({ publicLabel: 'shown' });
  });

  it('sanitizes a product expanded below the cart line variant', () => {
    const payload = {
      cart: {
        items: [
          {
            variant: {
              metadata: memberPrice,
              product: {
                metadata: { hideMembershipPriceForNonMembers: true, ...memberPrice },
                variants: [{ metadata: memberPrice }],
              },
            },
          },
          {
            product: { metadata: { hideMembershipPriceForNonMembers: false } },
            variant: {
              metadata: memberPrice,
              product: { metadata: { hideMembershipPriceForNonMembers: true, ...memberPrice } },
            },
          },
        ],
      },
    };

    const result = transformStoreCartPayload(payload) as typeof payload;

    expect(result.cart.items[0].variant.metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[0].variant.product.metadata).toEqual({
      hideMembershipPriceForNonMembers: true,
      publicLabel: 'shown',
    });
    expect(result.cart.items[0].variant.product.variants[0].metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[1].variant.metadata).toEqual({ publicLabel: 'shown' });
    expect(result.cart.items[1].variant.product.metadata).toEqual({
      hideMembershipPriceForNonMembers: true,
      publicLabel: 'shown',
    });
  });

  it('leaves non-cart error responses and empty carts unchanged', () => {
    const error = { message: 'Cart not found' };
    const empty = { cart: null };

    expect(transformStoreCartPayload(error)).toBe(error);
    expect(transformStoreCartPayload(empty)).toBe(empty);
  });

  it('uses the requesting customer, not the cart customer, for member visibility', async () => {
    const cart = {
      cart: {
        customer: { groups: [{ id: 'member-group' }] },
        items: [
          { product: { metadata: { hideMembershipPriceForNonMembers: true } }, variant: { metadata: memberPrice } },
        ],
      },
    };
    const response = { json: jest.fn((body: unknown) => body) };
    const next = jest.fn();

    jest.mocked(resolveMemberState).mockResolvedValueOnce({ isMember: false, groupIds: [] });
    await cartMembershipPriceVisibilityMiddleware(
      {} as AuthenticatedMedusaRequest,
      response as unknown as MedusaResponse,
      next as MedusaNextFunction,
    );

    expect(next).toHaveBeenCalledTimes(1);
    expect((response.json(cart) as typeof cart).cart.items[0].variant.metadata).toEqual({ publicLabel: 'shown' });

    jest.mocked(resolveMemberState).mockResolvedValueOnce({ isMember: true, groupIds: ['member-group'] });
    const memberResponse = { json: jest.fn((body: unknown) => body) };
    await cartMembershipPriceVisibilityMiddleware(
      {} as AuthenticatedMedusaRequest,
      memberResponse as unknown as MedusaResponse,
      jest.fn() as MedusaNextFunction,
    );

    expect(memberResponse.json(cart)).toBe(cart);
  });
});
