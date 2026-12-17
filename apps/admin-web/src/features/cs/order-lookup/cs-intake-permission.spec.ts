import { requirementMet } from '@/lib/auth/mutation-permission';
import { useCreateCsIntake } from '@/lib/services/cs-intakes/mutations';

it('접수는 상담 쓰기와 주문 읽기가 모두 필요하다', () => {
  const requirement = useCreateCsIntake.permission;

  expect(requirementMet(new Set(['cs.inquiry.write']), requirement)).toBe(false);
  expect(requirementMet(new Set(['order.order.read']), requirement)).toBe(false);
  expect(requirementMet(new Set(['cs.inquiry.write', 'order.order.read']), requirement)).toBe(true);
  expect(requirementMet(new Set(['cs.inquiry.read', 'order.order.read']), requirement)).toBe(false);
});
