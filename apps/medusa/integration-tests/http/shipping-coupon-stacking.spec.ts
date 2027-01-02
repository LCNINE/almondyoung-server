import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { ContainerRegistrationKeys, PromotionActions } from '@medusajs/framework/utils';
import { updateCartPromotionsWorkflow } from '@medusajs/medusa/core-flows';
import { FakeWallet, WALLET_BASE_URL, setupCommerce, createShippingFixedPromo, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';
const wallet = new FakeWallet();

/**
 * 배송비 쿠폰은 한 장만 (#1215). Medusa 2.24 는 한 배송 방법에 할인이 둘인 카트를 주문으로 바꾸지 못한다(결제 뒤 실패).
 * 쿠폰을 붙일 때 거절하고, 다른 길로 둘이 붙었으면 주문 완료가 사유와 함께 멈추는지 본다.
 */
medusaIntegrationTestRunner({
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    let c: Commerce;
    const ctx = { api, getContainer };
    beforeAll(async () => {
      await wallet.start();
    });
    afterAll(async () => wallet.stop());
    beforeEach(async () => {
      wallet.reset();
      c = await setupCommerce(ctx);
      await createShippingFixedPromo(ctx, c, 'S1', 500);
      await createShippingFixedPromo(ctx, c, 'S2', 500);
    });

    const newCart = async () => {
      const cart = await api.post(
        '/store/carts',
        {
          region_id: c.regionId,
          sales_channel_id: c.salesChannelId,
          email: 'b@x.test',
          items: [{ variant_id: c.variants.C, quantity: 1 }],
          shipping_address: {
            first_name: 'a', last_name: 'b', address_1: 'x', city: '서울', country_code: 'kr', postal_code: '04524', phone: '01000000000',
          },
        },
        c.storeHeaders,
      );
      return cart.data.cart.id as string;
    };
    const addShipping = (id: string) =>
      api.post(`/store/carts/${id}/shipping-methods/bulk`, { option_ids: [c.groups.flat.shippingOptionId] }, c.storeHeaders);
    const apply = (id: string, codes: string[]) =>
      api.post(`/store/carts/${id}/promotions`, { promo_codes: codes }, { ...c.storeHeaders, validateStatus: () => true });
    const codesOn = async (id: string) => {
      const { data } = await getContainer()
        .resolve(ContainerRegistrationKeys.QUERY)
        .graph({ entity: 'cart', fields: ['promotions.code', 'shipping_methods.adjustments.code'], filters: { id } });
      const cart = data[0] as any;
      return {
        promotions: cart.promotions.map((p: any) => p.code).sort(),
        adjustments: cart.shipping_methods.flatMap((m: any) => m.adjustments.map((a: any) => a.code)).sort(),
      };
    };
    const pay = async (id: string) => {
      const pc = await api.post('/store/payment-collections', { cart_id: id }, c.storeHeaders);
      const ses = await api.post(
        `/store/payment-collections/${pc.data.payment_collection.id}/payment-sessions`,
        { provider_id: 'pp_almond-payment_almond-payment' },
        c.storeHeaders,
      );
      wallet.simulateCheckout(ses.data.payment_collection.payment_sessions[0].data.intentId);
    };
    const complete = (id: string) =>
      api.post(`/store/carts/${id}/complete`, {}, { ...c.storeHeaders, validateStatus: () => true });

    it('배송비 쿠폰 한 장은 주문까지 간다', async () => {
      const id = await newCart();
      await addShipping(id);
      expect((await apply(id, ['S1'])).status).toBe(200);
      await pay(id);
      const done = await complete(id);
      expect(done.data.type).toBe('order');
    });

    it('둘째 배송비 쿠폰은 거절하고 첫째는 그대로 둔다 — 주문도 된다', async () => {
      const id = await newCart();
      await addShipping(id);
      await apply(id, ['S1']);
      const second = await apply(id, ['S2']);
      expect(second.status).toBe(400);
      expect(second.data.message).toBe('SHIPPING_COUPON_STACKED');
      expect(await codesOn(id)).toEqual({ promotions: ['S1'], adjustments: ['S1'] });
      await pay(id);
      expect((await complete(id)).data.type).toBe('order');
    });

    // 배송 방법이 없으면 배송비 쿠폰은 붙지 않는다(붙을 대상이 없다) — 미리 붙여 두었다가 나중에 둘이 되는 길은 없다.
    it('배송 방법을 고르기 전에는 배송비 쿠폰이 붙지 않고, 고른 뒤에도 따라붙지 않는다', async () => {
      const id = await newCart();
      expect((await apply(id, ['S1'])).status).toBe(200);
      expect((await apply(id, ['S2'])).status).toBe(200);
      expect(await codesOn(id)).toEqual({ promotions: [], adjustments: [] });
      await addShipping(id);
      expect(await codesOn(id)).toEqual({ promotions: [], adjustments: [] });
    });

    it('한 번에 두 장을 보내도 거절하고 아무것도 붙이지 않는다', async () => {
      const id = await newCart();
      await addShipping(id);
      const both = await apply(id, ['S1', 'S2']);
      expect(both.status).toBe(400);
      expect(await codesOn(id)).toEqual({ promotions: [], adjustments: [] });
    });

    it('다른 길로 두 장이 붙은 카트는 주문 완료가 사유와 함께 멈춘다', async () => {
      const id = await newCart();
      await addShipping(id);
      await updateCartPromotionsWorkflow(getContainer()).run({
        input: { cart_id: id, promo_codes: ['S1', 'S2'], action: PromotionActions.ADD },
      });
      expect((await codesOn(id)).adjustments).toEqual(['S1', 'S2']);
      await pay(id);
      const done = await complete(id);
      expect(done.status).toBe(400);
      expect(done.data.message).toBe('SHIPPING_COUPON_STACKED');
    });
  },
});
