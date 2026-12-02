import { orderEditToken } from './order-edit-token';

describe('orderEditToken', () => {
  const salesOrderId = '11111111-1111-4111-8111-111111111111';

  it('is stable regardless of key order', () => {
    const left = orderEditToken({ kind: 'split_unreserved', salesOrderId, fingerprint: { a: 1, b: 2 } });
    const right = orderEditToken({ kind: 'split_unreserved', salesOrderId, fingerprint: { b: 2, a: 1 } });
    expect(left).toBe(right);
    expect(left).toHaveLength(64);
  });

  it('changes when kind, order or fingerprint changes', () => {
    const base = orderEditToken({ kind: 'split_unreserved', salesOrderId, fingerprint: { a: 1 } });
    expect(orderEditToken({ kind: 'allocation_tier', salesOrderId, fingerprint: { a: 1 } })).not.toBe(base);
    expect(
      orderEditToken({
        kind: 'split_unreserved',
        salesOrderId: '22222222-2222-4222-8222-222222222222',
        fingerprint: { a: 1 },
      }),
    ).not.toBe(base);
    expect(orderEditToken({ kind: 'split_unreserved', salesOrderId, fingerprint: { a: 2 } })).not.toBe(base);
  });
});
