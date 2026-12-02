import { AddLineItemsBody } from '../validators';

const item = (quantity: number) => ({ variant_id: 'variant_1', quantity });

describe('AddLineItemsBody', () => {
  it('parses a valid body', () => {
    expect(AddLineItemsBody.safeParse({ items: [item(2)] }).success).toBe(true);
  });

  it('rejects empty items', () => {
    expect(AddLineItemsBody.safeParse({ items: [] }).success).toBe(false);
  });

  it('rejects more than 10 items', () => {
    expect(AddLineItemsBody.safeParse({ items: Array.from({ length: 11 }, () => item(1)) }).success).toBe(false);
  });

  it('rejects quantity 0 and 100', () => {
    expect(AddLineItemsBody.safeParse({ items: [item(0)] }).success).toBe(false);
    expect(AddLineItemsBody.safeParse({ items: [item(100)] }).success).toBe(false);
  });

  it('rejects non-integer quantity', () => {
    expect(AddLineItemsBody.safeParse({ items: [item(1.5)] }).success).toBe(false);
  });
});
