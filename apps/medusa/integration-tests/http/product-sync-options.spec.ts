import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { WALLET_BASE_URL, setupCommerce, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';

const PRICES = [{ amount: 1000, currency_code: 'krw' }];

/** 상품 전용 옵션(Medusa 2.16+)을 이름으로 맞추는 동작. 기본 계약은 product-sync.spec.ts 가 본다. */
medusaIntegrationTestRunner({
  inApp: true,
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    describe('POST /admin/product-sync/products/:id — 옵션 맞추기', () => {
      let c: Commerce;
      beforeEach(async () => {
        c = await setupCommerce({ api, getContainer });
      });

      const create = async (name: string) => {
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
              prices: PRICES,
            })),
          },
          c.adminHeaders,
        );
        return res.data.product;
      };
      const sync = (id: string, body: unknown) =>
        api.post(`/admin/product-sync/products/${id}`, body, { ...c.adminHeaders, validateStatus: () => true });
      const read = async (id: string) => (await api.get(`/admin/products/${id}`, c.adminHeaders)).data.product;
      const idOf = (product: any, title: string) => product.variants.find((v: any) => v.title === title)?.id;
      const options = async (id: string) =>
        (await read(id)).options.map((o: any) => [o.title, o.values.map((v: any) => v.value).sort()]).sort();
      /** 이 스펙이 쓰는 이름의 옵션 행 전부(픽스처 상품의 옵션은 뺀다). 상품에 안 달린 채 남은 옵션도 여기에 잡힌다. */
      const optionRows = async () => {
        const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
        const { data } = await query.graph({
          entity: 'product_option',
          fields: ['id', 'title', 'values.value'],
          filters: { title: ['색상', '컬러', '크기'] },
        });
        return data.map((o: any) => [o.title, (o.values ?? []).map((v: any) => v.value).sort()]).sort();
      };

      it('옵션을 하나 더한다', async () => {
        const a = await create('a');
        const res = await sync(a.id, {
          options: [
            { title: '색상', values: ['빨강', '파랑'] },
            { title: '크기', values: ['대'] },
          ],
          variants: ['빨강', '파랑'].map((color) => ({
            id: idOf(a, color),
            title: color,
            options: { 색상: color, 크기: '대' },
            prices: PRICES,
          })),
        });
        expect(res.status).toBe(200);
        expect(await options(a.id)).toEqual([
          ['색상', ['빨강', '파랑']],
          ['크기', ['대']],
        ]);
        const after = await read(a.id);
        expect(after.variants.map((v: any) => v.options.map((o: any) => o.value).sort()).sort()).toEqual([
          ['대', '빨강'],
          ['대', '파랑'],
        ]);
      });

      it('옵션값을 바꿔 치우면 안 쓰는 값이 남지 않는다', async () => {
        const a = await create('a');
        const res = await sync(a.id, {
          options: [{ title: '색상', values: ['빨강', '초록'] }],
          variants: [
            { id: idOf(a, '빨강'), title: '빨강', options: { 색상: '빨강' }, prices: PRICES },
            { title: '초록', sku: 'a-초록', options: { 색상: '초록' }, prices: PRICES },
          ],
        });
        expect(res.status).toBe(200);
        expect(await optionRows()).toEqual([['색상', ['빨강', '초록']]]);
      });

      it('옵션 이름을 바꾸다 상품 수정에서 실패해도, 다시 보내면 옵션이 겹치지 않는다', async () => {
        const a = await create('a');
        const body = {
          options: [{ title: '컬러', values: ['빨강', '파랑'] }],
          variants: ['빨강', '파랑'].map((color) => ({
            id: idOf(a, color),
            title: color,
            options: { 컬러: color },
            prices: PRICES,
          })),
        };
        const product = getContainer().resolve(Modules.PRODUCT);
        const spy = jest.spyOn(product as any, 'updateProducts').mockRejectedValueOnce(new Error('injected'));
        const failed = await sync(a.id, body);
        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
        expect(failed.status).toBe(500);

        const res = await sync(a.id, body);
        expect(res.status).toBe(200);
        expect(await options(a.id)).toEqual([['컬러', ['빨강', '파랑']]]);
        expect(await optionRows()).toEqual([['컬러', ['빨강', '파랑']]]);
      });

      it('options 를 안 보내면 옵션을 건드리지 않는다', async () => {
        const a = await create('a');
        const res = await sync(a.id, { title: 'a2' });
        expect(res.status).toBe(200);
        expect(await optionRows()).toEqual([['색상', ['빨강', '파랑']]]);
      });

      it('option_ids 는 받지 않는다', async () => {
        const a = await create('a');
        const res = await sync(a.id, { option_ids: [] });
        expect(res.status).toBe(400);
      });
    });
  },
});
