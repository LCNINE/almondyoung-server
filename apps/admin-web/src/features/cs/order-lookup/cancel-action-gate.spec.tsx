/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { CancelActionGate } from './cancel-action-gate';

jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('./cancel-preview', () => ({
  CancelPreview: ({ paymentHref }: { paymentHref?: string }) => (
    <p data-payment-href={paymentHref ?? ''}>상품 취소 작업 열림</p>
  ),
}));

const permissions = usePermissions as jest.Mock;
const orderId = '11111111-1111-4111-8111-111111111111';

function renderGate() {
  render(<CancelActionGate orderId={orderId} lines={[]} />);
}

beforeEach(() => permissions.mockReset());

it.each([
  [['order.order.edit'], '주문 취소'],
  [['order.order.cancel'], '주문 편집'],
  [[], '주문 편집, 주문 취소'],
])(
  '필요 권한 중 하나라도 없으면 상품 취소를 잠그고 이유와 인계 길을 보인다',
  (held, label) => {
    permissions.mockReturnValue({
      status: 'ready',
      permissions: new Set(held),
    });

    renderGate();

    expect(
      screen
        .getByRole('button', { name: '상품 취소 적용' })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(
      screen.getByText(
        `필요한 권한: ${label}. 권한 있는 주문 담당자에게 이 주문의 상품 취소를 넘기세요.`
      )
    ).toBeTruthy();
    expect(screen.queryByText('상품 취소 작업 열림')).toBeNull();
  }
);

it('두 권한이 모두 있으면 취소 작업을 연다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['order.order.edit', 'order.order.cancel']),
  });

  renderGate();

  expect(screen.getByText('상품 취소 작업 열림')).toBeTruthy();
});

it('권한 조회가 끝나기 전에는 요청을 열지 않는다', () => {
  permissions.mockReturnValue({ status: 'loading', permissions: new Set() });

  renderGate();

  expect(
    screen
      .getByRole('button', { name: '상품 취소 적용' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/권한을 확인 중입니다/)).toBeTruthy();
});

it.each([
  [
    '결제 조회 권한이 있으면',
    ['payment.payment.read'],
    'intent-1',
    '/payments/intent-1',
  ],
  ['결제 조회 권한이 없으면', [], 'intent-1', ''],
  ['결제 번호가 없으면', ['payment.payment.read'], null, ''],
])('%s 결제 상세 경로를 맞게 넘긴다', (_, extra, walletIntentId, href) => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['order.order.edit', 'order.order.cancel', ...extra]),
  });

  render(
    <CancelActionGate
      orderId={orderId}
      lines={[]}
      walletIntentId={walletIntentId}
    />
  );

  expect(
    screen.getByText('상품 취소 작업 열림').getAttribute('data-payment-href')
  ).toBe(href);
});
