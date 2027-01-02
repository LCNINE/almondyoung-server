/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { SendExtraActionGate } from './send-extra-action-gate';

jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('./send-extra-preview', () => ({
  SendExtraPreview: () => <form aria-label="보낼 것 더하기 폼" />,
}));

const permissions = jest.mocked(usePermissions);
const props = {
  orderId: '11111111-1111-4111-8111-111111111111',
  lines: [],
  closed: false,
  originalTotalAmount: 1000,
};

it('추가 발송 권한이 없으면 폼을 숨기고 버튼을 비활성으로 둔다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    roles: [],
    permissions: new Set(['order.order.edit']),
  });

  render(<SendExtraActionGate {...props} />);

  expect(screen.queryByRole('form', { name: '보낼 것 더하기 폼' })).toBeNull();
  expect(screen.getByText(/필요한 권한: 추가 발송/)).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: '보낼 것 더하기 적용' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('주문 편집과 추가 발송 권한이 있으면 폼을 연다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    roles: [],
    permissions: new Set(['order.order.edit', 'order.claim.write']),
  });

  render(<SendExtraActionGate {...props} />);

  expect(screen.getByRole('form', { name: '보낼 것 더하기 폼' })).toBeTruthy();
});
