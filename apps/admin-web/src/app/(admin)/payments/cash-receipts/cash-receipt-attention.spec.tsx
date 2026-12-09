/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import type { CashReceiptAttentionItem } from '@/lib/types/dto/wallet';
import { CashReceiptAttention } from './cash-receipt-attention';

const retry = jest.fn();
let items: CashReceiptAttentionItem[] = [];

jest.mock('@/lib/services/wallet', () => ({
  useCashReceiptAttention: () => ({
    data: { data: items, lastAuditAt: '2026-12-08T21:00:00Z' },
    isLoading: false,
    isError: false,
  }),
  useRetryCashReceipt: () => ({ mutateAsync: retry, isPending: false }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/hooks/use-user-names', () => ({
  useUserNames: () => ({
    user1: { loginId: 'customer1', username: '테스트 고객' },
  }),
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn(), info: jest.fn() },
}));

const item = (
  overrides: Partial<CashReceiptAttentionItem>
): CashReceiptAttentionItem => ({
  source: 'RECEIPT',
  receiptId: 'receipt-1',
  providerReceiptId: 'P1',
  userId: 'user1',
  paymentDate: '20261205',
  chargeAmount: 9900,
  refundedAmount: 3000,
  ours: { status: 'ISSUED', amount: 9900 },
  theirs: { status: '발급 완료', amount: 9900 },
  reason: 'CANCEL_REJECTED',
  reasonMessage: '효성이 취소를 거절했어요',
  attentionAt: '2026-12-08T00:00:00Z',
  lastAttemptAt: '2026-12-08T00:00:00Z',
  attemptCount: 2,
  autoRetrying: false,
  ...overrides,
});

const rows = () => screen.getAllByRole('row').slice(1);

const httpError = (statusCode: number, body: Record<string, string>) =>
  Object.assign(new Error(body.message), { statusCode, response: body });

beforeEach(() => {
  jest.clearAllMocks();
  items = [];
});

it('shows the mockup intro, summary cards and cell phrasing', () => {
  jest.useFakeTimers({ now: new Date('2026-12-09T12:00:00Z'), doNotFake: ['setTimeout', 'clearTimeout'] });
  items = [
    item({ attentionAt: '2026-12-06T12:00:00Z' }),
    item({ providerReceiptId: 'P9', attentionAt: '2026-12-08T12:00:00Z' }),
  ];
  render(<CashReceiptAttention />);
  jest.useRealTimers();

  expect(screen.getByText('자동이체 출금분 현금영수증을 자동으로 맞추지 못한 건이에요.')).toBeTruthy();
  expect(screen.getByText('사유와 효성 기록을 확인해 주세요.')).toBeTruthy();
  expect(screen.getByText('2건')).toBeTruthy();
  expect(screen.getByText('3일 전')).toBeTruthy();
  const [row] = rows();
  expect(within(row).getByText('12. 5. (토)')).toBeTruthy();
  expect(within(row).getByText('6,900원')).toBeTruthy();
  expect(within(row).getByText('9,900원 중 3,000원 환불')).toBeTruthy();
  expect(within(row).getByText('9,900원 발급됨')).toBeTruthy();
  expect(within(row).getByText('취소 거절로 멈춤')).toBeTruthy();
  expect(within(row).getByText('9,900원 발급 완료')).toBeTruthy();
  expect(within(row).getByText('취소 안 됨')).toBeTruthy();
  expect(within(row).getByText('6,900원 영수증만 남아야 해요.')).toBeTruthy();
  expect(within(row).getByText('2번 시도 후 멈춤')).toBeTruthy();
});

it('shows the empty text under a filter with no rows', async () => {
  items = [item({ reason: 'ISSUE_REJECTED' })];
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  await user.click(screen.getByRole('button', { name: /결과 모름/ }));

  expect(screen.getByText('이 조건의 건이 없어요.')).toBeTruthy();
});

it('shows auto retry text instead of button for OUTCOME_UNKNOWN', () => {
  items = [
    item({
      providerReceiptId: 'P2',
      reason: 'OUTCOME_UNKNOWN',
      ours: { status: 'PENDING', amount: 9900 },
      theirs: null,
      autoRetrying: true,
    }),
  ];
  render(<CashReceiptAttention />);

  const [row] = rows();
  expect(within(row).getByText('자동 재시도 중')).toBeTruthy();
  expect(within(row).getByText('10분마다')).toBeTruthy();
  expect(within(row).queryByRole('button', { name: '다시 맞추기' })).toBeNull();
});

it('filter pills filter rows by reason group', async () => {
  items = [
    item({ providerReceiptId: 'A', reason: 'ISSUE_REJECTED' }),
    item({ providerReceiptId: 'B', reason: 'CANCEL_REJECTED' }),
    item({ providerReceiptId: 'C', reason: 'OUTCOME_UNKNOWN', autoRetrying: true }),
    item({ providerReceiptId: 'D', source: 'AUDIT', reason: 'STATUS_MISMATCH' }),
    item({ providerReceiptId: 'E', source: 'AUDIT', reason: 'ONLY_AT_HYOSUNG', receiptId: null }),
    item({ providerReceiptId: 'F', source: 'AUDIT', reason: 'AMOUNT_MISMATCH' }),
    item({ providerReceiptId: 'G', reason: 'REISSUE_PENDING', autoRetrying: true }),
  ];
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  expect(rows()).toHaveLength(7);

  await user.click(screen.getByRole('button', { name: /효성이 거절/ }));
  expect(rows()).toHaveLength(2);

  await user.click(screen.getByRole('button', { name: /결과 모름/ }));
  expect(rows()).toHaveLength(1);

  await user.click(screen.getByRole('button', { name: /효성과 다름/ }));
  expect(rows()).toHaveLength(3);

  await user.click(screen.getByRole('button', { name: /전체/ }));
  expect(rows()).toHaveLength(7);
});

it('retry button opens confirm dialog with amounts', async () => {
  items = [item({})];
  retry.mockResolvedValue({ resolved: true });
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  await user.click(screen.getByRole('button', { name: '다시 맞추기' }));
  const dialog = screen.getByRole('alertdialog');

  expect(within(dialog).getByText('현금영수증을 다시 맞출까요?')).toBeTruthy();
  expect(dialog.textContent).toContain('customer1 회원의 12. 5. 출금분이에요. 받은 금액은 6,900원이에요.');
  expect(dialog.textContent).toContain('효성에서 영수증을 다시 조회한 뒤 이렇게 맞춰요.');
  const changes = within(dialog).getAllByRole('listitem').map((li) => li.textContent);
  expect(changes).toEqual([
    '9,900원 영수증을 취소해요.',
    '6,900원 영수증을 새로 발급해요. (공급가 6,273원, 부가세 627원)',
  ]);
  expect(dialog.textContent).toContain(
    '고객에게 돈이 오가지는 않아요. 영수증 기록만 바뀌어요.'
  );
  expect(within(dialog).getByRole('button', { name: '아니요' })).toBeTruthy();

  await user.click(within(dialog).getByRole('button', { name: '네, 다시 맞출게요' }));

  expect(retry).toHaveBeenCalledWith(
    expect.objectContaining({ source: 'RECEIPT', receiptId: 'receipt-1', providerReceiptId: 'P1' })
  );
  expect(toast.success).toHaveBeenCalled();
});

it('keeps the row and says so when the audit retry is not resolved yet', async () => {
  items = [item({ source: 'AUDIT', reason: 'AMOUNT_MISMATCH' })];
  retry.mockResolvedValue({ resolved: false });
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  await user.click(screen.getByRole('button', { name: '다시 맞추기' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: '네, 다시 맞출게요' })
  );

  expect(within(rows()[0]).getByText('아직 맞추는 중이에요. 잠시 뒤 다시 확인해 주세요.')).toBeTruthy();
  expect(toast.success).not.toHaveBeenCalled();
});

it('shows the server message when Hyosung cannot be reached', async () => {
  items = [item({})];
  retry.mockRejectedValue(
    httpError(502, { error: 'HYOSUNG_LOOKUP_UNAVAILABLE', message: '효성에 연결하지 못했어요' })
  );
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  await user.click(screen.getByRole('button', { name: '다시 맞추기' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: '네, 다시 맞출게요' })
  );

  expect(toast.error).toHaveBeenCalledWith('효성에 연결하지 못했어요');
  expect(within(rows()[0]).getByText('효성에 연결하지 못했어요')).toBeTruthy();
});

it('points at the replacement row when the replacement is not live', async () => {
  items = [
    item({ receiptId: 'receipt-a', providerReceiptId: 'A', reason: 'STATUS_MISMATCH' }),
    item({ receiptId: 'receipt-b', providerReceiptId: 'B', reason: 'ISSUE_REJECTED' }),
  ];
  retry.mockRejectedValue(
    Object.assign(new Error('대신한 영수증을 다시 맞춰 주세요'), {
      statusCode: 409,
      response: {
        error: 'CASH_RECEIPT_REPLACEMENT_NOT_LIVE',
        message: '대신한 영수증을 다시 맞춰 주세요',
        replacementReceiptId: 'receipt-b',
      },
    })
  );
  const user = userEvent.setup();
  render(<CashReceiptAttention />);

  await user.click(within(rows()[0]).getByRole('button', { name: '다시 맞추기' }));
  await user.click(
    within(screen.getByRole('alertdialog')).getByRole('button', { name: '네, 다시 맞출게요' })
  );

  expect(within(rows()[0]).getByText('대신한 영수증을 다시 맞춰 주세요')).toBeTruthy();
  expect(within(rows()[0]).getByRole('button', { name: '대신한 영수증 보기' })).toBeTruthy();
  expect(rows()[1].getAttribute('data-highlighted')).toBe('true');
});

it('shows no retry button while a reissue waits for the issue switch', () => {
  items = [item({ reason: 'REISSUE_PENDING', autoRetrying: false })];
  render(<CashReceiptAttention />);

  const [row] = rows();
  expect(within(row).queryByRole('button', { name: '다시 맞추기' })).toBeNull();
  expect(within(row).getByText('발급 스위치 꺼짐')).toBeTruthy();
});
