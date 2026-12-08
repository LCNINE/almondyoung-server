import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { Modules } from '@medusajs/framework/utils';
import {
  createApiKeysWorkflow,
  createProductsWorkflow,
  createRegionsWorkflow,
  createSalesChannelsWorkflow,
  linkSalesChannelsToApiKeyWorkflow,
} from '@medusajs/core-flows';

jest.setTimeout(180 * 1000);

medusaIntegrationTestRunner({
  inApp: true,
  env: {},
  testSuite: ({ api, getContainer }) => {
    let headers: { headers: Record<string, string> };
    let regionId: string;
    let salesChannelId: string;
    let variantId: string;

    beforeAll(async () => {
      const container = getContainer();
      const userModule = container.resolve(Modules.USER);
      const [user] = await userModule.createUsers([{ email: 'cart-visibility@test.local' }]);

      const { result: channels } = await createSalesChannelsWorkflow(container).run({
        input: { salesChannelsData: [{ name: 'Cart visibility' }] },
      });
      salesChannelId = channels[0].id;

      const { result: regions } = await createRegionsWorkflow(container).run({
        input: { regions: [{ name: 'KR', currency_code: 'krw', countries: ['kr'] }] },
      });
      regionId = regions[0].id;

      const fulfillment = container.resolve(Modules.FULFILLMENT);
      const profiles = await fulfillment.listShippingProfiles({});
      const shippingProfileId =
        profiles[0]?.id ?? (await fulfillment.createShippingProfiles([{ name: 'default', type: 'default' }]))[0].id;

      const { result: products } = await createProductsWorkflow(container).run({
        input: {
          products: [
            {
              title: 'Cart visibility product',
              status: 'published',
              metadata: { hideMembershipPriceForNonMembers: true },
              shipping_profile_id: shippingProfileId,
              sales_channels: [{ id: salesChannelId }],
              options: [{ title: 'Size', values: ['M'] }],
              variants: [
                {
                  title: 'M',
                  sku: 'CART-VISIBILITY-M',
                  manage_inventory: false,
                  options: { Size: 'M' },
                  prices: [{ amount: 10000, currency_code: 'krw' }],
                  metadata: { membershipPrice: 8000, membershipTieredPrices: [{ quantity: 2, price: 7000 }] },
                },
              ],
            },
          ],
        },
      });
      variantId = products[0].variants[0].id;

      const { result: keys } = await createApiKeysWorkflow(container).run({
        input: { api_keys: [{ title: 'cart visibility key', type: 'publishable', created_by: user.id }] },
      });
      await linkSalesChannelsToApiKeyWorkflow(container).run({
        input: { id: keys[0].id, add: [salesChannelId] },
      });
      headers = { headers: { 'x-publishable-api-key': keys[0].token } };
    });

    it('hides member prices from guest cart create, retrieve and edit responses', async () => {
      const created = await api.post(
        '/store/carts',
        {
          region_id: regionId,
          sales_channel_id: salesChannelId,
          items: [{ variant_id: variantId, quantity: 1 }],
        },
        headers,
      );
      const cartId = created.data.cart.id;

      const retrieved = await api.get(
        `/store/carts/${cartId}?fields=*items,*items.variant,*items.variant.product`,
        headers,
      );
      const edited = await api.post(`/store/carts/${cartId}`, { email: 'cart-guest@test.local' }, headers);

      for (const response of [created, retrieved, edited]) {
        const line = response.data.cart.items[0];
        expect(JSON.stringify(line)).not.toContain('membershipPrice');
        expect(JSON.stringify(line)).not.toContain('membershipTieredPrices');
        expect(line.unit_price).toBe(10000);
      }

      expect(retrieved.data.cart.items[0].variant).toBeDefined();
    });
  },
});
