import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { FakeWallet, WALLET_BASE_URL, setupCommerce, placeOrder, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';
const wallet = new FakeWallet();

/** 스토어 API 는 화면이 쓰는 필드만 돌려준다(src/api/store/field-selection.ts). */
medusaIntegrationTestRunner({
  inApp: true,
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  disableAutoTeardown: true,
  testSuite: ({ api, getContainer }) => {
    let c: Commerce;
    const ctx = { api, getContainer };
    beforeAll(async () => {
      await wallet.start();
      c = await setupCommerce(ctx);
      await placeOrder(ctx, c, wallet, { lines: [{ variant: 'A', quantity: 1 }] });
    });
    afterAll(async () => wallet.stop());

    const get = (url: string) => api.get(url, c.storeHeaders).catch((e: any) => e.response);
    const q = encodeURIComponent;

    it.each([
      ['/store/regions', `fields=${q('*orders')}`],
      ['/store/regions', `fields=${q('id,orders.email')}`],
      ['/STORE/regions', `fields=${q('id,orders.email')}`],
      ['/store/regions/', `fields=${q('id,orders.email')}`],
      ['/store/regions', `fields[]=${q('id,orders.email')}`],
      ['/store/regions', `fields=id&fields=${q('orders.email')}`],
      ['/store/products', `fields=${q('id,sales_channels.orders.email')}`],
      ['/store/products', `fields=${q('id,-sales_channels.orders.email')}`],
      ['/store/products', `fields=${q('id,sales_channels.carts.email')}`],
      ['/store/products', `fields=${q('id,variants.inventory_items.inventory.location_levels.stocked_quantity')}`],
      ['/store/products', `fields=${q('id,variants.prices.amount')}`],
      ['/store/products', `fields.x=${q('sales_channels.orders.email')}`],
      ['/store/collections', `fields=${q('id,products.sales_channels.orders.email')}`],
      ['/store/product-categories', `fields=${q('id,products.sales_channels.orders.email')}`],
      ['/store/shipping-options', `cart_id=none&fields=${q('id,service_zone.fulfillment_set.location.sales_channels.orders.email')}`],
    ])('%s?%s — 목록 밖 관계는 응답에 없다', async (path, query) => {
      const body = JSON.stringify((await get(`${path}?${query}`)).data);
      expect(body).not.toMatch(/"(orders|carts|sales_channels|prices|inventory_items|email)":/);
    });

    it('화면이 쓰는 상품 필드는 그대로 나온다', async () => {
      const region = (await get('/store/regions')).data.regions[0];
      const fields = '*variants.calculated_price,+variants.inventory_quantity,+variants.metadata,*variants.options,+metadata,+tags,*categories';
      const res = await get(`/store/products?region_id=${region.id}&fields=${q(fields)}`);
      expect(res.status).toBe(200);
      const [product] = res.data.products;
      expect(product.title).toEqual(expect.any(String));
      expect(product.variants[0]).toHaveProperty('calculated_price');
      expect(product.variants[0]).toHaveProperty('inventory_quantity');
      expect(product).toHaveProperty('categories');
    });
  },
});
