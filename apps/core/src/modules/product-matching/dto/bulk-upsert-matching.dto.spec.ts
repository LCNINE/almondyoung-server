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
    const first = item({ expectUnlinked: true, expectNotLive: true, keepUnlinked: true, masterId: randomUUID() });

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
    ['a non boolean expectUnlinked', { items: [item({ expectUnlinked: 'yes' })] }],
    ['a non boolean expectNotLive', { items: [item({ expectNotLive: 'yes' })] }],
    ['a non boolean keepUnlinked', { items: [item({ keepUnlinked: 'yes' })] }],
    ['an invalid nested newSku', { items: [item({ links: [{ newSku: { name: '' } }] })] }],
    ['a link without skuId or newSku', { items: [item({ links: [{ quantity: 1 }] })] }],
  ])('rejects %s', async (_name, body) => {
    await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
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

  it('rejects a duplicate variantId regardless of letter case', async () => {
    const variantId = randomUUID();

    await expect(
      validate({ items: [item({ variantId }), item({ variantId: variantId.toUpperCase() })] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
