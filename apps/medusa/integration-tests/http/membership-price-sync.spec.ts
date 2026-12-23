import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { Modules } from '@medusajs/framework/utils';
import { WALLET_BASE_URL, setupCommerce, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';

/** channel-adapter 가 상시 멤버십가를 교체하는 라우트. 어느 순간에도 멤버십가가 비면 안 된다. */
medusaIntegrationTestRunner({
  inApp: true,
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    describe('POST /admin/membership-prices/products/:id', () => {
      let c: Commerce;
      let listId: string;
      let product: any;

      const createProduct = async (name: string) => {
        const colors = ['빨강', '파랑'];
        const res = await api.post(
          '/admin/products',
          {
            title: name,
            status: 'draft',
            options: [{ title: '색상', values: colors }],
            variants: colors.map((color) => ({
              title: color,
              sku: `${name}-${color}`,
              options: { 색상: color },
              prices: [{ amount: 1000, currency_code: 'krw' }],
            })),
          },
          c.adminHeaders,
        );
        return res.data.product;
      };
      const variantId = (p: any, color: string) => p.variants.find((v: any) => v.title === color).id;
      const sync = (p: any, prices: Array<[string, number]>) =>
        api.post(
          `/admin/membership-prices/products/${p.id}`,
          { price_list_id: listId, prices: prices.map(([color, amount]) => ({ variant_id: variantId(p, color), amount })) },
          { ...c.adminHeaders, validateStatus: () => true },
        );
      const listPrices = async () => {
        const rows = await getContainer()
          .resolve(Modules.PRICING)
          .listPrices({ price_list_id: [listId] } as any);
        return rows.map((r: any) => ({ id: r.id, amount: Number(r.amount) })).sort((a, b) => a.amount - b.amount);
      };
      const amounts = async () => (await listPrices()).map((r) => r.amount);

      beforeEach(async () => {
        c = await setupCommerce({ api, getContainer });
        product = await createProduct('a');
        const res = await api.post(
          '/admin/price-lists',
          { title: 'Membership Prices', description: 'd', type: 'sale', status: 'active', prices: [] },
          c.adminHeaders,
        );
        listId = res.data.price_list.id;
      });

      it('넣고, 바꾸고, 빼는 것을 요청 한 번씩으로 한다', async () => {
        expect((await sync(product, [['빨강', 900], ['파랑', 800]])).status).toBe(200);
        expect(await amounts()).toEqual([800, 900]);

        const res = await sync(product, [['빨강', 700], ['파랑', 800]]);
        expect(res.data).toEqual({ created: 0, updated: 1, deleted: 0 });
        expect(await amounts()).toEqual([700, 800]);

        await sync(product, []);
        expect(await amounts()).toEqual([]);
      });

      it('같은 값을 다시 보내면 행을 건드리지 않는다', async () => {
        await sync(product, [['빨강', 900]]);
        const before = await listPrices();
        expect((await sync(product, [['빨강', 900]])).data).toEqual({ created: 0, updated: 0, deleted: 0 });
        expect(await listPrices()).toEqual(before);
      });

      /** 실제로 DB 를 바꾼 뒤 던져, 커밋은 됐는데 실패로 보이는 상황을 만든다. */
      const failAfter = async (method: string, run: () => Promise<any>) => {
        const pricing = getContainer().resolve(Modules.PRICING) as any;
        const original = pricing[method].bind(pricing);
        const spy = jest.spyOn(pricing, method).mockImplementationOnce(async (...args: any[]) => {
          await original(...args);
          throw new Error('injected');
        });
        try {
          const res = await run();
          expect(spy).toHaveBeenCalled();
          return res;
        } finally {
          spy.mockRestore();
        }
      };
      /** 옛 방식이 남긴 중복 행을 만든다. */
      const addDuplicate = (color: string, amount: number) =>
        api.post(
          `/admin/price-lists/${listId}/prices/batch`,
          { create: [{ variant_id: variantId(product, color), amount, currency_code: 'krw' }] },
          c.adminHeaders,
        );

      it('금액을 고친 직후 실패해도 멤버십가가 남고, 다시 보내면 맞춰진다', async () => {
        await sync(product, [['빨강', 900]]);
        const res = await failAfter('updatePriceListPrices', () => sync(product, [['빨강', 700]]));
        expect(res.status).toBe(500);
        expect(await amounts()).toHaveLength(1);

        expect((await sync(product, [['빨강', 700]])).status).toBe(200);
        expect(await amounts()).toEqual([700]);
      });

      it('중복 행을 지운 직후 실패해도 멤버십가가 남고, 다시 보내면 하나로 맞춰진다', async () => {
        await sync(product, [['빨강', 900]]);
        await addDuplicate('빨강', 600);
        expect(await amounts()).toEqual([600, 900]);

        const res = await failAfter('softDeletePrices', () => sync(product, [['빨강', 700]]));
        expect(res.status).toBe(500);
        expect((await amounts()).length).toBeGreaterThan(0);

        expect((await sync(product, [['빨강', 700]])).status).toBe(200);
        expect(await amounts()).toEqual([700]);
      });

      it('같은 상품을 동시에 바꿔도 가격이 겹치지 않는다', async () => {
        await sync(product, [['빨강', 900]]);
        const results = await Promise.all([sync(product, [['빨강', 700]]), sync(product, [['빨강', 600]])]);
        expect(results.map((r) => r.status)).toEqual([200, 200]);
        expect(await amounts()).toHaveLength(1);
      });

      it('다른 상품의 가격은 건드리지 않고, 남의 옵션은 거절한다', async () => {
        const other = await createProduct('b');
        await sync(other, [['빨강', 500]]);
        await sync(product, [['빨강', 900]]);
        await sync(product, []);
        expect(await amounts()).toEqual([500]);

        const res = await api.post(
          `/admin/membership-prices/products/${product.id}`,
          { price_list_id: listId, prices: [{ variant_id: variantId(other, '빨강'), amount: 1 }] },
          { ...c.adminHeaders, validateStatus: () => true },
        );
        expect(res.status).toBe(400);
        expect(await amounts()).toEqual([500]);
      });
    });
  },
});
