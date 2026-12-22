import { randomUUID } from 'crypto';
import { BadRequestException } from '@nestjs/common';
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
    const first = item({ expectUnlinked: true, masterId: randomUUID() });

    await expect(validate({ items: [first] })).resolves.toMatchObject({ items: [first] });
    await expect(validate({ items: Array.from({ length: 500 }, () => item()) })).resolves.toBeDefined();
  });

  it.each([
    ['no items', { items: [] }],
    ['501 items', { items: Array.from({ length: 501 }, () => item()) }],
    ['missing items', {}],
    ['a null item', { items: [null] }],
    ['an array item', { items: [[]] }],
    ['a missing variantId', { items: [item({ variantId: undefined })] }],
    ['a non UUID variantId', { items: [item({ variantId: 'x' })] }],
    ['a non boolean expectUnlinked', { items: [item({ expectUnlinked: 'yes' })] }],
    ['an invalid nested newSku', { items: [item({ links: [{ newSku: { name: '' } }] })] }],
    ['a link without skuId or newSku', { items: [item({ links: [{ quantity: 1 }] })] }],
  ])('rejects %s', async (_name, body) => {
    await expect(validate(body)).rejects.toBeInstanceOf(BadRequestException);
  });

  it('rejects a duplicate variantId regardless of letter case', async () => {
    const variantId = randomUUID();

    await expect(
      validate({ items: [item({ variantId }), item({ variantId: variantId.toUpperCase() })] }),
    ).rejects.toBeInstanceOf(BadRequestException);
  });
});
