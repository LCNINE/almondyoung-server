/** @jest-environment jsdom */
import type { ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import type { ProgressItem } from '@/lib/api/domains/orders/order-progress.shape';

let mockMemo = '처음 메모';
let mockUserId: string | undefined = 'user-a';
const mockMutateMemo = jest.fn();

jest.mock('@/lib/api/domains', () => ({
  orders: {
    salesOrders: {
      getSalesOrder: jest.fn(async (id: string) => ({
        id,
        memo: mockMemo,
        lines: [],
      })),
    },
  },
}));
jest.mock('@/lib/api/domains/orders/order-cs.client', () => ({
  orderCsClient: {
    contacts: jest.fn(),
    createContact: jest.fn(),
    context: jest.fn(async () => ({
      boxes: [],
      otherOrders: [],
      moreOtherOrders: false,
    })),
  },
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useUpdateSalesOrderMemo: () => ({
    mutate: (
      data: unknown,
      options: {
        onSuccess: (value: unknown) => void;
        onError: (error: unknown) => void;
      }
    ) => mockMutateMemo(data).then(options.onSuccess, options.onError),
    mutateAsync: (data: unknown) => mockMutateMemo(data),
    isPending: false,
  }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({
    data: mockUserId ? { id: mockUserId } : undefined,
    isError: false,
    refetch: jest.fn(),
  }),
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) => <>{children}</>,
  CanOpen: ({ children }: { children: ReactNode }) => <>{children}</>,
}));
jest.mock('@/features/main/read-gate', () => ({
  useReadGate: () => ({ enabled: true, pending: false, failed: false }),
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => () => '박직원',
}));
jest.mock('@/features/cs/order-lookup/order-fulfillment-section', () => ({
  OrderFulfillmentSection: () => null,
}));
jest.mock('../components/shortage-cell', () => ({ ShortageCell: () => null }));
jest.mock('../components/shortage-split-action', () => ({
  ShortageSplitAction: () => null,
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

import { orderCsClient } from '@/lib/api/domains/orders/order-cs.client';
import { loadContactDraft } from '@/features/cs/order-lookup/contact-draft-recovery';
import { CsDetail } from './cs-detail';
import { emptyCsDraft } from './cs-drafts';
import { useBoardDrafts } from './use-board-drafts';

const item = (id: string) =>
  ({
    salesOrderId: id,
    orderNo: `no-${id}`,
    channelOrderId: id,
    salesChannel: 'medusa',
    customerName: '김하나',
    orderedAt: '2026-11-24T00:00:00Z',
    state: 'created',
    stageEnteredAt: '2026-11-24T00:00:00Z',
    stuck: false,
    settlement: null,
    walletIntentId: null,
    allocationTier: null,
    fulfillmentOrderId: null,
    shortage: null,
    cs: null,
  }) as ProgressItem;

function Board({ orderId }: { orderId: string }) {
  const { drafts, setDraft } = useBoardDrafts(mockUserId);
  return (
    <CsDetail
      key={orderId}
      stage="fo"
      item={item(orderId)}
      inList
      now={new Date('2026-11-25T00:00:00Z')}
      draft={drafts[orderId] ?? emptyCsDraft()}
      setDraft={setDraft}
      onClose={jest.fn()}
    />
  );
}

let client: QueryClient;
const tree = (orderId: string) => (
  <QueryClientProvider client={client}>
    <Board orderId={orderId} />
  </QueryClientProvider>
);
const lost = { response: { status: 502, data: { message: 'Bad Gateway' } } };
const createContact = jest.mocked(orderCsClient.createContact);
const contacts = jest.mocked(orderCsClient.contacts);
const body = () => screen.getByLabelText<HTMLInputElement>('연락 내용');
const memoBox = () => screen.getByLabelText<HTMLTextAreaElement>('메모 내용');
const press = (name: string) =>
  fireEvent.click(screen.getByRole('button', { name }));
const writeContact = (text: string) => {
  press('통화함');
  fireEvent.change(body(), { target: { value: text } });
};

let nextId = 0;
beforeEach(() => {
  nextId = 0;
  mockMemo = '처음 메모';
  mockUserId = 'user-a';
  mockMutateMemo.mockReset();
  createContact.mockReset();
  contacts.mockReset().mockResolvedValue([]);
  window.sessionStorage.clear();
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => `id-${(nextId += 1)}`,
  });
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

it('연락 저장이 502 로 끊기면 글을 잠그고 같은 요청으로 다시 확인해 한 번만 남긴다', async () => {
  createContact.mockRejectedValueOnce(lost).mockResolvedValueOnce();
  render(tree('o1'));
  writeContact('배송 문의');
  press('남기기');

  await screen.findByText(/저장 여부를 확인하지 못했습니다/);
  expect(body().disabled).toBe(true);
  expect(body().value).toBe('배송 문의');

  press('다시 확인');
  await waitFor(() => expect(createContact).toHaveBeenCalledTimes(2));
  expect(createContact.mock.calls[1][0]).toEqual(
    createContact.mock.calls[0][0]
  );
  await waitFor(() => expect(body().value).toBe(''));
});

it('확실한 거절은 이유를 보이고 글을 고칠 수 있다', async () => {
  createContact.mockRejectedValueOnce({
    response: { status: 400, data: { message: '날짜를 확인해 주세요.' } },
  });
  render(tree('o1'));
  writeContact('배송 문의');
  press('남기기');

  await screen.findByText('날짜를 확인해 주세요.');
  expect(body().disabled).toBe(false);
  expect(body().value).toBe('배송 문의');
});

it('다른 주문을 보고 돌아와도 결과를 모르는 연락은 같은 요청으로 이어진다', async () => {
  createContact.mockRejectedValueOnce(lost).mockResolvedValueOnce();
  const view = render(tree('o1'));
  writeContact('배송 문의');
  press('남기기');
  await screen.findByText(/저장 여부를 확인하지 못했습니다/);

  view.rerender(tree('o2'));
  expect(body().value).toBe('');
  view.rerender(tree('o1'));
  expect(body().value).toBe('배송 문의');
  press('다시 확인');
  await waitFor(() => expect(createContact).toHaveBeenCalledTimes(2));
  expect(createContact.mock.calls[1][0].id).toBe(
    createContact.mock.calls[0][0].id
  );
});

it('본인이 저장한 메모의 응답이 끊겨도 다른 사람이 바꿨다고 하지 않는다', async () => {
  mockMutateMemo.mockImplementationOnce(async () => {
    mockMemo = '내 메모';
    throw lost;
  });
  render(tree('o1'));
  fireEvent.click(await screen.findByRole('button', { name: '고치기' }));
  fireEvent.change(memoBox(), { target: { value: '내 메모' } });
  press('저장');

  await screen.findByText(/지금 메모가 쓰신 글과 같습니다/);
  expect(screen.queryByText(/다른 사람이 메모를 먼저/)).toBeNull();
  expect(screen.queryByLabelText('메모 내용')).toBeNull();
});

it('늦게 온 메모 응답은 그 사이 새로 쓴 글을 지우지 않는다', async () => {
  let finish: (value: unknown) => void = () => {};
  mockMutateMemo.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    })
  );
  render(tree('o1'));
  fireEvent.click(await screen.findByRole('button', { name: '고치기' }));
  fireEvent.change(memoBox(), { target: { value: '첫 글' } });
  press('저장');
  await waitFor(() => expect(mockMutateMemo).toHaveBeenCalledTimes(1));
  fireEvent.change(memoBox(), { target: { value: '둘째 글' } });
  await act(async () => finish({}));

  expect(memoBox().value).toBe('둘째 글');
});

it('담당자가 바뀌면 앞사람이 적던 글을 보이지 않고 늦은 응답도 새 화면에 닿지 않는다', async () => {
  let fail: (error: unknown) => void = () => {};
  createContact.mockReturnValueOnce(
    new Promise((_, reject) => {
      fail = reject;
    })
  );
  const view = render(tree('o1'));
  writeContact('앞사람 글');
  press('남기기');
  await waitFor(() => expect(createContact).toHaveBeenCalledTimes(1));

  mockUserId = 'user-b';
  view.rerender(tree('o1'));
  await act(async () => fail(lost));

  expect(body().value).toBe('');
  expect(screen.queryByText(/저장 여부를 확인하지 못했습니다/)).toBeNull();
  expect(JSON.stringify({ ...window.sessionStorage })).not.toContain(
    '앞사람 글'
  );
});

it('보드를 나가면 보내지 않은 글은 지우고 결과를 모르는 글은 남긴다', async () => {
  createContact.mockRejectedValueOnce(lost);
  const view = render(tree('o1'));
  writeContact('결과 모름');
  press('남기기');
  await screen.findByText(/저장 여부를 확인하지 못했습니다/);
  view.rerender(tree('o2'));
  writeContact('보내지 않음');
  view.unmount();

  expect(loadContactDraft('user-a', 'o1')?.outcomeUnknown).toBe(true);
  expect(loadContactDraft('user-a', 'o2')).toBeNull();
});

it('연락 목록과 다시 연락할 날은 전처럼 보인다', async () => {
  contacts.mockResolvedValue([
    {
      id: 'c1',
      outcome: 'no_answer',
      authorId: 'user-a',
      at: '2026-11-24T00:00:00Z',
      followUpOn: '2000-01-01',
      body: '',
    },
  ]);
  render(tree('o1'));

  await screen.findByText('01-01 다시 연락 — 지남');
  expect(screen.getByRole('list', { name: '연락 기록 목록' })).toBeTruthy();
});
