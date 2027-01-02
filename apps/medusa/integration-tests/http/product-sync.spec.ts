import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { WALLET_BASE_URL, setupCommerce, Commerce } from './fixtures/partial-cancel-fixture';

jest.setTimeout(300 * 1000);
process.env.WALLET_BASE_URL = WALLET_BASE_URL;
process.env.WALLET_API_KEY = 'test-wallet-key';

const PRICES = [{ amount: 1000, currency_code: 'krw' }];
const variantOf = (product: any, color: string) => product.variants.find((v: any) => v.title === color);

/** channel-adapter 가 기존 상품을 고치는 라우트. Medusa 버전을 올려도 이 스펙은 그대로 통과해야 한다(#1215). */
medusaIntegrationTestRunner({
  inApp: true,
  env: { WALLET_BASE_URL, WALLET_API_KEY: 'test-wallet-key' },
  testSuite: ({ api, getContainer }) => {
    describe('POST /admin/product-sync/products/:id', () => {
      let c: Commerce;
      beforeEach(async () => {
        c = await setupCommerce({ api, getContainer });
      });

      const create = async (name: string, extra: Record<string, unknown> = {}) => {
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
            ...extra,
          },
          c.adminHeaders,
        );
        return res.data.product;
      };
      const sync = (id: string, body: unknown) =>
        api.post(`/admin/product-sync/products/${id}`, body, { ...c.adminHeaders, validateStatus: () => true });
      const read = async (id: string) => (await api.get(`/admin/products/${id}`, c.adminHeaders)).data.product;
      const state = async (id: string) => {
        const p = await read(id);
        return {
          title: p.title,
          options: p.options.map((o: any) => [o.title, o.values.map((v: any) => v.value).sort()]),
          variants: p.variants
            .map((v: any) => [v.sku, v.options.map((o: any) => o.value), (v.prices ?? []).map((x: any) => x.amount)])
            .sort(),
        };
      };
      const line = (product: any, color: string, optionTitle = '색상') => ({
        id: variantOf(product, color)?.id,
        title: color,
        options: { [optionTitle]: color },
        prices: PRICES,
      });
      const green = (name: string) => ({
        title: '초록',
        sku: `${name}-초록`,
        options: { 색상: '초록' },
        prices: PRICES,
      });

      it('같은 내용을 다시 보내면 그대로다', async () => {
        const a = await create('a');
        const before = await state(a.id);
        const res = await sync(a.id, {
          title: 'a',
          options: [{ title: '색상', values: ['빨강', '파랑'] }],
          variants: [line(a, '빨강'), line(a, '파랑')],
        });
        expect(res.status).toBe(200);
        expect(await state(a.id)).toEqual(before);
      });

      it('옵션값과 variant 를 더한다', async () => {
        const a = await create('a');
        const res = await sync(a.id, {
          options: [{ title: '색상', values: ['빨강', '파랑', '초록'] }],
          variants: [line(a, '빨강'), line(a, '파랑'), green('a')],
        });
        expect(res.status).toBe(200);
        const after = await state(a.id);
        expect(after.options).toEqual([['색상', ['빨강', '초록', '파랑']]]);
        expect(after.variants).toHaveLength(3);
        expect(after.variants).toContainEqual(['a-초록', ['초록'], [1000]]);
      });

      it('옵션 이름을 바꾼다', async () => {
        const a = await create('a');
        const res = await sync(a.id, {
          options: [{ title: '컬러', values: ['빨강', '파랑'] }],
          variants: [line(a, '빨강', '컬러'), line(a, '파랑', '컬러')],
        });
        expect(res.status).toBe(200);
        const after = await read(a.id);
        expect((await state(a.id)).options).toEqual([['컬러', ['빨강', '파랑']]]);
        expect(after.variants.map((v: any) => v.id).sort()).toEqual(a.variants.map((v: any) => v.id).sort());
      });

      it('빠진 variant 와 옵션값을 지운다', async () => {
        const a = await create('a');
        const res = await sync(a.id, { options: [{ title: '색상', values: ['빨강'] }], variants: [line(a, '빨강')] });
        expect(res.status).toBe(200);
        const after = await state(a.id);
        expect(after.options).toEqual([['색상', ['빨강']]]);
        expect(after.variants).toEqual([['a-빨강', ['빨강'], [1000]]]);
      });

      it('다른 상품의 같은 이름 옵션은 건드리지 않는다', async () => {
        const a = await create('a');
        const b = await create('b');
        const before = await state(b.id);
        const res = await sync(a.id, { options: [{ title: '색상', values: ['빨강'] }], variants: [line(a, '빨강')] });
        expect(res.status).toBe(200);
        expect(await state(b.id)).toEqual(before);
      });

      it('가격 단계에서 실패해도 다시 보내면 맞춰진다', async () => {
        const a = await create('a');
        const options = [{ title: '색상', values: ['빨강', '파랑', '초록'] }];
        const pricing = getContainer().resolve(Modules.PRICING);
        const spy = jest.spyOn(pricing as any, 'upsertPriceSets').mockRejectedValueOnce(new Error('injected'));
        const failed = await sync(a.id, { options, variants: [line(a, '빨강'), line(a, '파랑'), green('a')] });
        expect(spy).toHaveBeenCalledTimes(1);
        spy.mockRestore();
        expect(failed.status).toBe(500);

        // adapter 는 다시 보낼 때 지금 상품을 읽어 variant id 를 채운다
        const now = await read(a.id);
        const res = await sync(a.id, {
          options,
          variants: [line(now, '빨강'), line(now, '파랑'), { ...green('a'), id: variantOf(now, '초록')?.id }],
        });
        expect(res.status).toBe(200);
        const after = await state(a.id);
        expect(after.variants).toHaveLength(3);
        expect(after.variants).toContainEqual(['a-초록', ['초록'], [1000]]);
      });

      it('100KB 를 넘는 본문을 받는다', async () => {
        const a = await create('a');
        const res = await sync(a.id, { metadata: { blob: 'x'.repeat(150_000) } });
        expect(res.status).toBe(200);
        expect((await read(a.id)).metadata.blob).toHaveLength(150_000);
      });

      it('shipping_profile_id 가 null 이면 배송 프로필 연결을 푼다', async () => {
        const a = await create('a', { shipping_profile_id: c.groups.flat.shippingProfileId });
        const profile = async () => {
          const query = getContainer().resolve(ContainerRegistrationKeys.QUERY);
          const { data } = await query.graph({
            entity: 'product',
            fields: ['id', 'shipping_profile.id'],
            filters: { id: a.id },
          });
          return (data[0] as any).shipping_profile?.id ?? null;
        };
        expect(await profile()).toBe(c.groups.flat.shippingProfileId);
        const res = await sync(a.id, { shipping_profile_id: null });
        expect(res.status).toBe(200);
        expect(await profile()).toBeNull();
      });

      it('응답이 기본 상품 수정 라우트와 같은 필드를 준다', async () => {
        const a = await create('a');
        const core = (await api.post(`/admin/products/${a.id}`, { title: 'a2' }, c.adminHeaders)).data.product;
        const ours = (await sync(a.id, { title: 'a2' })).data.product;
        expect(Object.keys(ours).sort()).toEqual(Object.keys(core).sort());
        expect(Object.keys(ours.variants[0]).sort()).toEqual(Object.keys(core.variants[0]).sort());
      });

      it('없는 상품은 404 not_found 본문을 준다', async () => {
        const res = await sync('prod_none', { title: 'x' });
        expect(res.status).toBe(404);
        expect(res.data.type).toBe('not_found');
      });

      it('워크플로 안의 거절도 400 과 이유를 그대로 준다', async () => {
        const a = await create('a');
        await create('b');
        const res = await sync(a.id, { variants: [{ ...line(a, '빨강'), sku: 'b-빨강' }, line(a, '파랑')] });
        expect(res.status).toBe(400);
        expect(res.data.type).toBe('invalid_data');
        expect(res.data.message).toContain('b-빨강');
      });

      it('모르는 필드는 400 이다', async () => {
        const a = await create('a');
        const res = await sync(a.id, { nope: 1 });
        expect(res.status).toBe(400);
        expect(res.data.type).toBe('invalid_data');
      });
    });
  },
});
