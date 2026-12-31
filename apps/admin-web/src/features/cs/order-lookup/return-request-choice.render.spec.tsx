/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { usePermissionCheck } from '@/hooks/use-permission';
import { ReturnRequestChoice } from './return-request-choice';

jest.mock('@/hooks/use-permission', () => ({ usePermissionCheck: jest.fn() }));
jest.mock(
  '@/features/cs/return-exchange/components/request-return-dialog',
  () => ({
    RequestReturnDialog: ({
      orderId,
      onClose,
    }: {
      orderId: string;
      onClose: () => void;
    }) => (
      <div role="dialog" data-order-id={orderId}>
        <button type="button" onClick={onClose}>
          닫기
        </button>
      </div>
    ),
  })
);

const permissionCheck = usePermissionCheck as jest.Mock;
const allow = (reason: string | null = null) =>
  permissionCheck.mockReturnValue({ blockedReason: () => reason });

const button = () => screen.getByRole('button', { name: '반품·교환 접수하기' });

type ChoiceProps = React.ComponentProps<typeof ReturnRequestChoice>;

const show = (over: Partial<ChoiceProps> = {}) =>
  render(
    <ReturnRequestChoice
      medusaOrderId="order_123"
      status="processing"
      phase="shipping"
      {...over}
    />
  );

beforeEach(() => allow());

it.each(['shipping', 'delivered', 'external_shipped', null] as const)(
  '보낸 상품이 있거나 단계를 모르는 자사몰 주문은 접수 창을 연다 (%s)',
  (phase) => {
    show({ phase });
    expect(screen.queryByRole('dialog')).toBeNull();

    fireEvent.click(button());
    expect(screen.getByRole('dialog').getAttribute('data-order-id')).toBe(
      'order_123'
    );

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  }
);

it.each<[string, Partial<ChoiceProps>, RegExp]>([
  ['자사몰 주문이 아님', { medusaOrderId: undefined }, /자사몰 주문만/],
  ['취소된 주문', { status: 'cancelled' }, /닫힌 주문/],
  ['시간이 지나 닫힌 주문', { status: 'timeout' }, /닫힌 주문/],
  ['전부 취소된 단계', { phase: 'cancelled' }, /닫힌 주문/],
  ['아직 보내지 않음', { phase: 'preparing' }, /보낸 상품이 없/],
  ['디지털 상품만 있음', { phase: 'download_ready' }, /디지털 상품/],
])('접수할 수 없으면 끄고 까닭을 적는다 — %s', (_, over, reason) => {
  show(over);

  expect(button().hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(reason)).toBeTruthy();
});

it('권한이 없으면 끄고 필요한 권한을 적는다', () => {
  allow('필요한 권한: 반품·교환 접수');
  show();

  expect(button().hasAttribute('disabled')).toBe(true);
  expect(screen.getByText(/필요한 권한: 반품·교환 접수/)).toBeTruthy();
});
