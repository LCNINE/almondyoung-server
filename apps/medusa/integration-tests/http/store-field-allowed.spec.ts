import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { FakeWallet, WALLET_BASE_URL, setupCommerce, placeOrder, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';
const wallet = new FakeWallet();
const q = encodeURIComponent;

/**
 * 화면이 쓰는 깊은 필드가 «값으로» 나오는가. 코어(2.21+)는 자기 허용 목록에 없는 필드를 오류 없이 빼므로 상태 코드로는 못 본다.
 * 목록 밖 필드를 막는 쪽은 store-field-selection.spec.ts 가 본다. Medusa 를 올리면 두 스펙을 함께 본다(#1215).
 */
medusaIntegrationTestRunner({
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    let c: Commerce;
    const ctx = { api, getContainer };
    beforeAll(async () => {
      await wallet.start();
      c = await setupCommerce(ctx);
    });
    afterAll(async () => wallet.stop());
    const get = (url: string) => api.get(url, c.storeHeaders);

    it('장바구니: 품목의 옵션과 옵션 이름', async () => {
      const cart = await api.post(
        '/store/carts',
        { region_id: c.regionId, sales_channel_id: c.salesChannelId, items: [{ variant_id: c.variants.A, quantity: 1 }] },
        c.storeHeaders,
      );
      const res = await get(`/store/carts/${cart.data.cart.id}?fields=${q('*items.variant.options,*items.variant.options.option')}`);
      const options = res.data.cart.items[0].variant.options;
      expect(Array.isArray(options)).toBe(true);
      expect(options[0]).toHaveProperty('option');
    });

    it('주문: 결제 세션 데이터와 품목의 옵션', async () => {
      const { orderId, intentId } = await placeOrder(ctx, c, wallet, { lines: [{ variant: 'A', quantity: 1 }] });
      const fields = '+payment_collections.payment_sessions.data,*items.variant.options,*items.variant.options.option';
      const res = await get(`/store/orders/${orderId}?fields=${q(fields)}`);
      const [session] = res.data.order.payment_collections[0].payment_sessions;
      expect(session.data.intentId).toBe(intentId);
      expect(res.data.order.items[0].variant.options[0]).toHaveProperty('option');
    });

    it('상품: 두 단계 위 카테고리까지', async () => {
      const res = await get(`/store/products?region_id=${c.regionId}&fields=${q('*categories,*categories.parent_category,*categories.parent_category.parent_category')}`);
      expect(res.data.products[0]).toHaveProperty('categories');
    });

    it('카테고리: 두 단계 위 부모', async () => {
      const res = await get(`/store/product-categories?fields=${q('+is_active,*parent_category.parent_category')}`);
      expect(res.status).toBe(200);
    });
  },
});
