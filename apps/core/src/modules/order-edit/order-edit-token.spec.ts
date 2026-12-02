import { orderEditToken } from './order-edit-token';
import type { OrderEditInput } from './order-edit.types';

describe('orderEditToken', () => {
  const salesOrderId = '11111111-1111-4111-8111-111111111111';
  const edit: OrderEditInput = { kind: 'split_unreserved', shipmentId: '33333333-3333-4333-8333-333333333333' };

  it('is stable regardless of key order', () => {
    const left = orderEditToken({ kind: 'split_unreserved', salesOrderId, edit, fingerprint: { a: 1, b: 2 } });
    const right = orderEditToken({ kind: 'split_unreserved', salesOrderId, edit, fingerprint: { b: 2, a: 1 } });
    expect(left).toBe(right);
    expect(left).toHaveLength(64);
  });

  it('changes when kind, order or fingerprint changes', () => {
    const base = orderEditToken({ kind: 'split_unreserved', salesOrderId, edit, fingerprint: { a: 1 } });
    expect(orderEditToken({ kind: 'allocation_tier', salesOrderId, edit, fingerprint: { a: 1 } })).not.toBe(base);
    expect(
      orderEditToken({
        kind: 'split_unreserved',
        salesOrderId: '22222222-2222-4222-8222-222222222222',
        edit,
        fingerprint: { a: 1 },
      }),
    ).not.toBe(base);
    expect(orderEditToken({ kind: 'split_unreserved', salesOrderId, edit, fingerprint: { a: 2 } })).not.toBe(base);
  });

  it('changes when only the edit arguments change', () => {
    const base = orderEditToken({ kind: 'split_unreserved', salesOrderId, edit, fingerprint: { a: 1 } });
    const other = orderEditToken({
      kind: 'split_unreserved',
      salesOrderId,
      edit: { kind: 'split_unreserved', shipmentId: '44444444-4444-4444-8444-444444444444' },
      fingerprint: { a: 1 },
    });
    expect(other).not.toBe(base);
  });
});
