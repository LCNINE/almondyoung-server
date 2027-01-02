import { csManagementLink } from './cs-management-link';

it('실제 서버 라인 ID만 CS 상품 deep link로 전달한다', () => {
  const orderId = '11111111-1111-4111-8111-111111111111';
  const lineId = '22222222-2222-4222-8222-222222222222';

  expect(csManagementLink(orderId, lineId, 'cancel_line')).toEqual({
    href: `/cs/management?orderId=${orderId}&lineId=${lineId}&action=cancel_line`,
    hasLineTarget: true,
  });
  expect(csManagementLink(orderId, `${orderId}-line-0`, 'cancel_line')).toEqual(
    {
      href: `/cs/management?orderId=${orderId}`,
      hasLineTarget: false,
    }
  );
  expect(csManagementLink(orderId, `${orderId}-line-0`).hasLineTarget).toBe(
    false
  );
  expect(csManagementLink(orderId, `${orderId}-empty`).hasLineTarget).toBe(
    false
  );
});
