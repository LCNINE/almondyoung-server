import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import { BulkUpsertMatchingDto } from './bulk-upsert-matching.dto';

function validate(body: unknown) {
  return createGlobalValidationPipe().transform(body, { type: 'body', metatype: BulkUpsertMatchingDto });
}

function item(overrides: Record<string, unknown> = {}) {
  return { variantId: randomUUID(), links: [{ skuId: randomUUID() }], ...overrides };
}

describe('BulkUpsertMatchingDto', () => {
  it('accepts 1 to 500 items and keeps the item fields', async () => {
    const first = item({
      expectedLinks: [{ skuId: randomUUID(), quantity: 2 }],
      expectedPolicy: { preStockSellable: false, availabilityOverride: 'coming_soon', comingSoonDate: '2027-01-10' },
      expectNotLive: true,
      keepUnlinked: true,
      masterId: randomUUID(),
    });

    await expect(validate({ items: [first] })).resolves.toMatchObject({ items: [first] });
    await expect(validate({ items: Array.from({ length: 500 }, () => item()) })).resolves.toBeDefined();
  });

  it.each([
    ['no items', { items: [] }],
    ['501 items', { items: Array.from({ length: 501 }, () => item()) }],
    ['missing items', {}],
    ['omitted links', { items: [{ variantId: randomUUID() }] }],
    ['null links', { items: [item({ links: null })] }],
    ['an invalid masterId', { items: [item({ masterId: 'x' })] }],
    ['an invalid nested policy', { items: [item({ policy: { preStockSellable: 'yes' } })] }],
    ['a null item', { items: [null] }],
    ['an array item', { items: [[]] }],
    ['a missing variantId', { items: [item({ variantId: undefined })] }],
    ['a non UUID variantId', { items: [item({ variantId: 'x' })] }],
    ['expectedLinks that are not a list', { items: [item({ expectedLinks: true })] }],
    ['an expected link without a quantity', { items: [item({ expectedLinks: [{ skuId: randomUUID() }] })] }],
    ['an expected link without a stock', { items: [item({ expectedLinks: [{ quantity: 1 }] })] }],
    ['null expectedLinks', { items: [item({ expectedLinks: null })] }],
    ['a null expected link', { items: [item({ expectedLinks: [null] })] }],
    ['null expectedPolicy', { items: [item({ expectedPolicy: null })] }],
    ['an expectedPolicy that is not an object', { items: [item({ expectedPolicy: true })] }],
    ['an invalid expected policy value', { items: [item({ expectedPolicy: { preStockSellable: 'yes' } })] }],
    ['an expected date with a time', { items: [item({ expectedPolicy: { comingSoonDate: '2027-01-10T00:00:00Z' } })] }],
    ['a non boolean expectNotLive', { items: [item({ expectNotLive: 'yes' })] }],
    ['a non boolean keepUnlinked', { items: [item({ keepUnlinked: 'yes' })] }],
    ['an invalid nested newSku', { items: [item({ links: [{ newSku: { name: '' } }] })] }],
    ['a link without skuId or newSku', { items: [item({ links: [{ quantity: 1 }] })] }],
  ])('rejects %s', async (_name, body) => {
    await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('accepts as many expected links as may be stored', async () => {
    const links = Array.from({ length: 101 }, () => ({ skuId: randomUUID(), quantity: 1 }));

    await expect(validate({ items: [item({ links, expectedLinks: links })] })).resolves.toBeDefined();
  });

  it('keeps the inherited policy', async () => {
    const policy = { preStockSellable: true };

    await expect(validate({ items: [item({ policy })] })).resolves.toMatchObject({ items: [{ policy }] });
  });

  it('does not default omitted links to an empty array', () => {
    const dto = plainToInstance(BulkUpsertMatchingDto, { items: [{ variantId: randomUUID() }] });

    expect(dto.items[0].links).toBeUndefined();
    expect(validateSync(dto)).not.toHaveLength(0);
  });

  it('keeps an explicit empty links array', async () => {
    await expect(validate({ items: [item({ links: [] })] })).resolves.toMatchObject({ items: [{ links: [] }] });
  });

  it('keeps empty expected links and leaves omitted ones out', async () => {
    const dto = await validate({ items: [item({ expectedLinks: [] }), item()] });

    expect(dto.items[0].expectedLinks).toEqual([]);
    expect(dto.items[1].expectedLinks).toBeUndefined();
  });

  it('rejects a duplicate variantId regardless of letter case', async () => {
    const variantId = randomUUID();

    await expect(
      validate({ items: [item({ variantId }), item({ variantId: variantId.toUpperCase() })] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });

  describe('newStocks', () => {
    const stock = (overrides: Record<string, unknown> = {}) => ({
      variantId: randomUUID(),
      newSku: { name: '새 재고', holderId: randomUUID() },
      ...overrides,
    });

    it('accepts stock-only entries without items and keeps them', async () => {
      const first = stock();

      await expect(validate({ items: [], newStocks: [first] })).resolves.toMatchObject({ newStocks: [first] });
      await expect(validate({ items: [item()], newStocks: [stock()] })).resolves.toBeDefined();
    });

    it('accepts 500 entries across both lists', async () => {
      const body = {
        items: Array.from({ length: 200 }, () => item()),
        newStocks: Array.from({ length: 300 }, () => stock()),
      };

      await expect(validate(body)).resolves.toBeDefined();
    });

    it.each([
      ['501 entries across both lists', { items: [item()], newStocks: Array.from({ length: 500 }, () => stock()) }],
      ['both lists empty', { items: [], newStocks: [] }],
      ['missing items', { newStocks: [stock()] }],
      ['a non UUID variantId', { items: [], newStocks: [stock({ variantId: 'x' })] }],
      ['a missing newSku', { items: [], newStocks: [stock({ newSku: undefined })] }],
      ['an invalid newSku', { items: [], newStocks: [stock({ newSku: { name: '' } })] }],
      ['a null entry', { items: [], newStocks: [null] }],
    ])('rejects %s', async (_name, body) => {
      await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
    });

    it('재고 번호는 newStocks 에서만 받는다. 연결 안의 새 재고에 붙은 번호는 버린다', async () => {
      const id = randomUUID();
      const newSku = { id, name: '새 재고', holderId: randomUUID() };
      const dto = await validate({ items: [item({ links: [{ newSku }] })], newStocks: [stock({ newSku })] });

      expect(dto).toMatchObject({ newStocks: [{ newSku: { id } }] });
      expect(dto).not.toHaveProperty('items.0.links.0.newSku.id');
    });

    it('rejects a new stock id that is not a UUID or is repeated regardless of letter case', async () => {
      const id = randomUUID();
      const withId = (value: string) => stock({ newSku: { id: value, name: '새 재고', holderId: randomUUID() } });

      await expect(validate({ items: [], newStocks: [withId('x')] })).rejects.toBeInstanceOf(BadRequestException);
      await expect(validate({ items: [], newStocks: [withId(id), withId(id.toUpperCase())] })).rejects.toBeInstanceOf(
        BadRequestException,
      );
      await expect(validate({ items: [], newStocks: [stock(), stock()] })).resolves.toBeDefined();
    });

    it('rejects a duplicate variantId regardless of letter case', async () => {
      const variantId = randomUUID();

      await expect(
        validate({ items: [], newStocks: [stock({ variantId }), stock({ variantId: variantId.toUpperCase() })] }),
      ).rejects.toBeInstanceOf(BadRequestException);
    });
  });
});
