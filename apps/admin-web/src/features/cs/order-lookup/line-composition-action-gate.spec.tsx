/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { LineCompositionActionGate } from './line-composition-action-gate';

jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('./line-composition-preview', () => ({
  LineCompositionPreview: () => <form aria-label="상품 변경 폼" />,
}));

const permissions = jest.mocked(usePermissions);
const props = {
  orderId: '11111111-1111-4111-8111-111111111111',
  lines: [
    {
      id: '22222222-2222-4222-8222-222222222222',
      productName: '상품',
      quantity: 1,
    },
  ],
  closed: false,
};

it('상품매칭 권한이 없으면 폼을 숨기고 권한 안내와 비활성 버튼을 보인다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    roles: [],
    permissions: new Set(['order.order.edit']),
  });

  render(<LineCompositionActionGate {...props} />);

  expect(screen.queryByRole('form', { name: '상품 변경 폼' })).toBeNull();
  expect(screen.getByText(/필요한 권한: 상품매칭/)).toBeTruthy();
  expect(
    screen
      .getByRole('button', { name: '상품 구성 적용' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('두 권한이 있으면 상품 변경 폼을 연다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    roles: [],
    permissions: new Set(['order.order.edit', 'order.matching.write']),
  });

  render(<LineCompositionActionGate {...props} />);

  expect(screen.getByRole('form', { name: '상품 변경 폼' })).toBeTruthy();
});
