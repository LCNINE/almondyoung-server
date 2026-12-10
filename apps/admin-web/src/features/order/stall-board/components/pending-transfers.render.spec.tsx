/**
 * @jest-environment jsdom
 */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { useState } from 'react';
import type { BoardStageKey } from '@/lib/api/domains/orders/order-progress.shape';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { RefundDto } from '@/lib/types/dto/wallet';
import type { SettlementView } from '@/lib/api/domains/orders/cancel-request.shape';

const mockListRefunds = jest.fn();
const mockConfirmRefund = jest.fn();
const mockExecuteBankRefund = jest.fn();
const mockPermission = jest.fn();
const mockGetSalesOrders = jest.fn();

jest.mock('@/lib/api/domains/wallet', () => ({
  walletApi: {
    listRefunds: (q: unknown) => mockListRefunds(q),
    confirmRefund: (id: string) => mockConfirmRefund(id),
    executeBankRefund: (id: string, account: unknown) =>
      mockExecuteBankRefund(id, account),
  },
}));
jest.mock('@/lib/api/domains/orders/sales-orders.client', () => ({
  salesOrders: {
    getSalesOrders: (q: unknown) => mockGetSalesOrders(q),
  },
}));
jest.mock('@/hooks/use-permission', () => ({
  useCan: () => mockPermission(),
  useCanOpen: () => mockPermission(),
  useCanRun: () => mockPermission(),
  usePermissionCheck: () => ({ can: () => mockPermission().allowed }),
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { PendingTransfers } from './pending-transfers';
import { GroupBand } from './group-band';
import { ManualRefundTodo } from '@/features/order/cancel-settlement/manual-refund-todo';

const NOW = new Date('2026-11-16T03:00:00.000Z');

const refund = (over: Partial<RefundDto> = {}): RefundDto => ({
  id: 'rf-1',
  chargeId: 'ch-1',
  intentId: 'pi-1',
  status: 'PENDING',
  amount: 12000,
  currency: 'KRW',
  reasonCode: null,
  reasonMessage: null,
  kind: 'ITEM_CANCEL',
  createdAt: '2026-11-16T01:00:00.000Z',
  manualConfirmable: true,
  execution: 'MANUAL',
  ...over,
});

const page = (rows: RefundDto[], total = rows.length) => ({
  data: rows,
  total,
  page: 1,
  limit: 100,
});

function renderWithClient(ui: React.ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>{ui}</QueryClientProvider>
  );
}

beforeEach(() => {
  mockListRefunds.mockReset();
  mockConfirmRefund.mockReset();
  mockExecuteBankRefund.mockReset();
  mockPermission.mockReturnValue({ status: 'ready', allowed: true });
  mockGetSalesOrders.mockReset();
  mockGetSalesOrders.mockResolvedValue({ data: [], total: 0, page: 1, limit: 100 });
});

describe('정체 보드 «송금 대기 환불»', () => {
  it('무통장 수동 대기만 공유 계좌 창을 열고 환불 성공 후 목록을 다시 읽는다', async () => {
    const bankRefund = refund({
      paymentMethodType: 'BANK_TRANSFER',
      refundReceiveAccount: {
        bank: '06',
        accountNumber: '1234567890',
        holderName: '테스트',
      },
    });
    const cardRefund = refund({ id: 'rf-card', paymentMethodType: 'TOSS' });
    mockListRefunds
      .mockResolvedValueOnce(page([bankRefund, cardRefund]))
      .mockResolvedValue(page([cardRefund]));
    mockExecuteBankRefund.mockResolvedValue({
      ...bankRefund,
      status: 'SUCCEEDED',
      manualConfirmable: false,
    });
    renderWithClient(<PendingTransfers now={NOW} />);

    fireEvent.click(await screen.findByRole('button', { name: '송금하기' }));

    const dialog = screen.getByRole('dialog');
    expect(
      within(dialog).getByRole('heading', { name: '계좌로 환불' })
    ).toBeTruthy();
    expect(
      within(dialog).getByText('12,000원을 입력한 계좌로 환불해요.')
    ).toBeTruthy();
    expect(within(dialog).getByLabelText('환불 계좌번호')).toHaveProperty(
      'value',
      '1234567890'
    );
    expect(
      within(dialog).getByRole('button', { name: '직접 송금했어요' })
    ).toBeTruthy();

    fireEvent.click(
      within(dialog).getByRole('button', { name: '계좌로 환불' })
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(mockExecuteBankRefund).toHaveBeenCalledWith(
      'rf-1',
      bankRefund.refundReceiveAccount
    );
    expect(mockConfirmRefund).not.toHaveBeenCalled();
    expect(await screen.findByText('송금 대기 환불 1건')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '송금하기' })).toBeNull();
    expect(screen.getByRole('button', { name: '송금 완료' })).toBeTruthy();
  });

  it('사람이 닫을 대기 환불만 보이고, 주문을 못 찾으면 그 결제로 간다', async () => {
    mockListRefunds.mockResolvedValue(
      page([
        refund(),
        refund({ id: 'rf-card', manualConfirmable: false, execution: 'AUTO' }),
      ])
    );
    renderWithClient(<PendingTransfers now={NOW} />);

    expect(await screen.findByText('송금 대기 환불 1건')).toBeTruthy();
    expect(mockListRefunds).toHaveBeenCalledWith({
      status: 'PENDING',
      page: 1,
      limit: 100,
    });
    expect(screen.getAllByText('12,000원')).toHaveLength(2);
    expect(screen.getAllByText('2시간')).toHaveLength(2);
    expect(
      screen.getByRole('link', { name: '결제 보기' }).getAttribute('href')
    ).toBe('/payments/pi-1');
  });

  it('결제의 주문을 찾아 고객 이름과 주문번호를 붙이고, 계좌가 없으면 받아야 한다고 보인다', async () => {
    mockListRefunds.mockResolvedValue(page([refund()]));
    mockGetSalesOrders.mockResolvedValue({
      data: [
        {
          id: 'so-1',
          walletIntentId: 'pi-1',
          customerName: '홍길동',
          displayOrderNo: '3900',
          orderDate: '2026-11-15T03:00:00.000Z',
          channelOrderId: 'order_1',
        },
      ],
      total: 1,
      page: 1,
      limit: 100,
    });
    renderWithClient(<PendingTransfers now={NOW} />);

    expect(await screen.findByText('홍길동')).toBeTruthy();
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      walletIntentIds: ['pi-1'],
      limit: 100,
    });
    expect(
      screen.getByRole('link', { name: '20261115-3900' }).getAttribute('href')
    ).toBe('/payments/pi-1');
    expect(screen.getByText('고객에게 받아야 함')).toBeTruthy();
  });

  it('[송금 완료]를 하면 목록을 다시 읽어 그 환불이 빠진다', async () => {
    mockListRefunds
      .mockResolvedValueOnce(page([refund()]))
      .mockResolvedValue(page([]));
    mockConfirmRefund.mockResolvedValue(
      refund({ status: 'SUCCEEDED', manualConfirmable: false })
    );
    renderWithClient(<PendingTransfers now={NOW} />);

    fireEvent.click(await screen.findByRole('button', { name: '송금 완료' }));
    await act(async () => {
      fireEvent.click(
        await screen.findByRole('button', { name: '송금 완료 확인' })
      );
    });

    await waitFor(() =>
      expect(screen.queryByText('송금 대기 환불 1건')).toBeNull()
    );
    expect(mockConfirmRefund).toHaveBeenCalledWith('rf-1');
    expect(mockListRefunds).toHaveBeenCalledTimes(2);
  });

  it('보드가 열린 동안 1분마다 다시 읽어, 취소가 반영되며 생긴 송금 대기를 보인다', async () => {
    jest.useFakeTimers();
    try {
      mockListRefunds
        .mockResolvedValueOnce(page([]))
        .mockResolvedValue(page([refund()]));
      renderWithClient(<PendingTransfers now={NOW} />);
      await waitFor(() => expect(mockListRefunds).toHaveBeenCalledTimes(1));
      expect(screen.queryByText('송금 대기 환불 1건')).toBeNull();

      await act(async () => {
        jest.advanceTimersByTime(60_000);
      });
      expect(await screen.findByText('송금 대기 환불 1건')).toBeTruthy();
    } finally {
      jest.useRealTimers();
    }
  });

  it('조회 권한이 없으면 부르지 않고 이유를 보인다', async () => {
    mockPermission.mockReturnValue({ status: 'ready', allowed: false });
    renderWithClient(<PendingTransfers now={NOW} />);

    expect(
      screen.getByText(/송금 대기 환불 · .*권한이 있어야 보입니다/)
    ).toBeTruthy();
    expect(mockListRefunds).not.toHaveBeenCalled();
  });

  it('불러오지 못하면 없는 것으로 숨기지 않고 다시 확인을 준다', async () => {
    mockListRefunds
      .mockRejectedValueOnce(new Error('down'))
      .mockResolvedValue(page([refund()]));
    renderWithClient(<PendingTransfers now={NOW} />);

    fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));
    expect(await screen.findByText('송금 대기 환불 1건')).toBeTruthy();
  });

  it('대기 환불이 한 번에 읽는 수보다 많으면 환불 내역으로 이어 준다', async () => {
    mockListRefunds.mockResolvedValue(page([refund()], 101));
    renderWithClient(<PendingTransfers now={NOW} />);

    const more = await screen.findByRole('link', {
      name: /대기 환불이 더 있습니다/,
    });
    expect(more.getAttribute('href')).toBe('/payments/refunds?status=PENDING');
  });

  it('송금 대기가 없으면 아무것도 그리지 않는다', async () => {
    mockListRefunds.mockResolvedValue(
      page([refund({ manualConfirmable: false })])
    );
    const { container } = renderWithClient(<PendingTransfers now={NOW} />);
    await waitFor(() => expect(mockListRefunds).toHaveBeenCalled());
    await waitFor(() => expect(container.textContent).toBe(''));
  });
});

describe('묶음 카드의 덧붙인 줄', () => {
  it('CS 카드를 누르면 취소 요청 버튼 라벨에 송금 대기 수가 붙는다', () => {
    const Harness = () => {
      const [stage, setStage] = useState<BoardStageKey>('accept');

      return (
        <GroupBand
          cells={[
            {
              key: 'cancel_request',
              open: 0,
              stuck: 0,
              gaveUp: 0,
              oldestAt: null,
            },
          ]}
          selectedStage={stage}
          onSelectStage={setStage}
          notes={{ cancel_request: '송금 대기 2' }}
        />
      );
    };

    render(<Harness />);

    fireEvent.click(screen.getByRole('button', { name: /^CS/ }));

    expect(
      screen.getByRole('button', { name: '취소 요청 0 송금 대기 2' })
    ).toBeTruthy();
  });
});

describe('계좌 송금으로 바꾼 행의 할 일', () => {
  const manual: SettlementView = {
    requestId: 'r1',
    phase: 'delayed',
    mode: 'manual',
    confirmedAt: '2026-11-16T01:00:00.000Z',
    startedAt: '2026-11-16T02:00:00.000Z',
    deadlineAt: '2026-11-19T01:00:00.000Z',
    lastFailure: null,
    marketRequest: false,
  };

  it('할 일과 그 결제의 환불 내역 링크', () => {
    render(<ManualRefundTodo settlement={manual} walletIntentId="pi-9" />);
    expect(
      screen.getByText(/고객 계좌로 송금한 뒤 \[완료 처리\]/)
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '환불 내역 보기' }).getAttribute('href')
    ).toBe('/payments/refunds?intentId=pi-9');
  });

  it('자동 정산 행에는 그리지 않는다', () => {
    const { container } = render(
      <ManualRefundTodo
        settlement={{ ...manual, mode: 'auto' }}
        walletIntentId="pi-9"
      />
    );
    expect(container.textContent).toBe('');
  });
});
