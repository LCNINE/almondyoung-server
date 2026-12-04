import { linkedCsCaseIds } from './linked-cs-cases';

const link = (
  sourceType: string,
  sourceId: string,
  targetType: string,
  targetId: string
) => ({
  id: `${sourceType}-${targetType}`,
  relationName: 'related_to',
  direction: 'outbound' as const,
  source: { type: sourceType, id: sourceId, externalRef: null },
  target: { type: targetType, id: targetId, externalRef: null },
  linkedEntity: { type: targetType, id: targetId, externalRef: null },
  metadata: {},
  occurredAt: '',
  createdAt: '',
});

it('이 주문에 직접 연결된 CS 건만 중복 없이 고른다', () => {
  const ids = linkedCsCaseIds('order-a', [
    link('sales_order', 'order-a', 'cs_case', 'case-1'),
    link('cs_case', 'case-2', 'sales_order', 'order-a'),
    link('sales_order', 'order-a', 'cs_case', 'case-1'),
    link('sales_order', 'order-b', 'cs_case', 'other-order-case'),
    link('sales_order_amendment', 'edit-a', 'cs_case', 'indirect-case'),
  ]);

  expect(ids).toEqual(['case-1', 'case-2']);
});
