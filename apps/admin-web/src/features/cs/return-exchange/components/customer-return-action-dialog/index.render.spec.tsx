/**
 * @jest-environment jsdom
 */
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  CustomerReturnView,
  ReturnSettlementPreview,
  SettleHeldCustomerReturnBody,
} from '@/lib/types/dto/customer-returns';
import { CustomerReturnActionDialog } from '.';

const mockPreview = jest.fn<Promise<ReturnSettlementPreview>, []>();
const mockSettleHeld = jest.fn<
  Promise<unknown>,
  [string, SettleHeldCustomerReturnBody]
>();

jest.mock('@/lib/api/domains/customer-returns', () => ({
  customerReturnApi: {
    settlementPreview: () => mockPreview(),
    settleHeld: (id: string, body: SettleHeldCustomerReturnBody) =>
      mockSettleHeld(id, body),
  },
}));
jest.mock('sonner', () => ({ toast: { success: jest.fn(), error: jest.fn() } }));

const PREVIEW: ReturnSettlementPreview = {
  itemValue: 20000,
  feeEstimate: { returnShipping: 3000, freeShippingBreak: 0, roundTrip: 0 },
  defaultPrepayAmount: 17000,
  prepaidAmount: 0,
};

const view = (over: Partial<CustomerReturnView> = {}) =>
  ({
    id: 'cr-1',
    order: { orderNo: 'A-1', channelOrderId: 'order_1', salesChannel: 'medusa' },
    channelReturnId: 'return_1',
    status: 'held',
    kind: 'return',
    feeBearer: 'customer',
    lines: [{ id: 'l-1', quantity: 2, missingQty: 0, items: [] }],
    ...over,
  }) as unknown as CustomerReturnView;

const open = (v = view()) =>
  render(
    <QueryClientProvider
      client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
    >
      <CustomerReturnActionDialog view={v} action={{ kind: 'settleHeld' }} onClose={jest.fn()} />
    </QueryClientProvider>
  );

const submitButton = () => screen.getByRole<HTMLButtonElement>('button', { name: '보류 정산' });
const fill = async (deduction: string) => {
  await userEvent.type(screen.getByLabelText('보류 차감액(원)'), deduction);
  await userEvent.type(screen.getByLabelText('메모'), '포장 훼손');
};

describe('보류 정산 창', () => {
  beforeEach(() => {
    mockPreview.mockReset().mockResolvedValue(PREVIEW);
    mockSettleHeld.mockReset().mockResolvedValue({});
  });
  afterEach(cleanup);

  it('차감액을 적으면 고객에게 돌려줄 금액을 보여 주고 그대로 보낸다', async () => {
    open();
    await screen.findByText(/20,000원/);
    await fill('5,000');

    expect(screen.getByText('고객에게 돌려줄 금액 약 12,000원')).toBeTruthy();
    await userEvent.click(submitButton());
    await waitFor(() =>
      expect(mockSettleHeld).toHaveBeenCalledWith('cr-1', { deduction: 5000, memo: '포장 훼손' })
    );
  });

  it('상품값을 넘는 차감은 보내지 못한다', async () => {
    open();
    await screen.findByText(/20,000원/);
    await fill('50000');

    expect(screen.getByText('상품값 20,000원보다 많이 뺄 수 없습니다.')).toBeTruthy();
    expect(submitButton().disabled).toBe(true);
  });

  it('돌려줄 돈이 남지 않으면 0원이라고 알린다', async () => {
    open();
    await screen.findByText(/20,000원/);
    await fill('18000');

    expect(screen.getByText('고객에게 돌려줄 금액이 없습니다(0원).')).toBeTruthy();
    expect(submitButton().disabled).toBe(false);
  });

  it('먼저 환불한 돈은 빼고 보여 준다', async () => {
    mockPreview.mockResolvedValue({ ...PREVIEW, prepaidAmount: 10000 });
    open();
    await screen.findByText(/20,000원/);
    await fill('2000');

    expect(screen.getByText('고객에게 더 돌려줄 금액 약 5,000원')).toBeTruthy();
    expect(screen.getByText(/먼저 환불 10,000원/)).toBeTruthy();
  });

  it('미도착으로 닫은 수량이 있으면 최대 금액이라고 알린다', async () => {
    open(view({ lines: [{ id: 'l-1', quantity: 2, missingQty: 1, items: [] }] as never }));
    await screen.findByText(/20,000원/);
    await fill('1000');

    expect(screen.getByText('고객에게 돌려줄 금액 최대 16,000원')).toBeTruthy();
    expect(screen.getByText('안 온 상품 1개 값은 여기서 더 빠집니다.')).toBeTruthy();
  });

  it('판매자 부담이면 배송비가 더 나갈 수 있다고 알린다', async () => {
    mockPreview.mockResolvedValue({
      ...PREVIEW,
      feeEstimate: { returnShipping: 0, freeShippingBreak: 0, roundTrip: 0 },
    });
    open(view({ feeBearer: 'seller' }));
    await screen.findByText(/20,000원/);
    await fill('20000');

    expect(screen.getByText('상품값에서 돌려줄 금액이 없습니다(0원).')).toBeTruthy();
    expect(screen.getByText('처음 낸 배송비를 돌려주는 반품이면 그만큼 더 나갑니다.')).toBeTruthy();
  });

  it('금액을 못 불러오면 차감은 막고, 다시 불러오면 이어 간다', async () => {
    mockPreview.mockRejectedValueOnce(new Error('down'));
    open();
    await screen.findByText('금액을 불러오지 못했습니다.');
    await fill('5000');
    expect(submitButton().disabled).toBe(true);

    await userEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
    await screen.findByText('고객에게 돌려줄 금액 약 12,000원');
    expect(submitButton().disabled).toBe(false);
  });

  it('금액을 못 불러와도 차감 없이는 정산할 수 있다', async () => {
    mockPreview.mockRejectedValue(new Error('down'));
    open();
    await screen.findByText('금액을 불러오지 못했습니다.');
    await fill('0');

    expect(submitButton().disabled).toBe(false);
  });
});
