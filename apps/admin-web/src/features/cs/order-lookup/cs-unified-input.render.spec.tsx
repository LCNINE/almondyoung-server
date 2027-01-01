/** @jest-environment jsdom */
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';

import CsOrderLookup from './index';
import { orderCsClient } from '@/lib/api/domains/orders/order-cs.client';
import { loadContactDraft, saveContactDraft } from './contact-draft-recovery';
import { saveCsIntakeDraft } from './cs-intake-recovery';
import {
  emptyContactDraft,
  withMemo,
} from '@/features/order/stall-board/cs/cs-drafts';
import type { MemoDraft } from '@/features/order/stall-board/cs/cs-drafts';
import { MemoEditor } from '@/features/order/stall-board/cs/memo-editor';
import { useBoardDrafts } from '@/features/order/stall-board/cs/use-board-drafts';
import { guardedNavigate } from '@/lib/navigation-guard';

const mockGetSalesOrder = jest.fn<Promise<unknown>, unknown[]>();
const mockUpdateSalesOrder = jest.fn<Promise<unknown>, unknown[]>();
const mockPush = jest.fn();
const mockReplace = jest.fn();
let mockOrderId = 'so-1';
let mockUserId = 'user-a';
let mockShowContact = true;
let mockMeHasData = true;
let mockMePending = false;
let mockMeError = false;
let mockShowHoldActions = false;
const mockRefetchMe = jest.fn();
let nextId = 0;

jest.mock('@/lib/api/domains', () => ({
  orders: {
    salesOrders: {
      getSalesOrder: (...args: unknown[]) => mockGetSalesOrder(...args),
      updateSalesOrder: (...args: unknown[]) => mockUpdateSalesOrder(...args),
    },
  },
}));
jest.mock('@/lib/api/domains/orders/order-cs.client', () => ({
  orderCsClient: { contacts: jest.fn(), createContact: jest.fn() },
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(`orderId=${mockOrderId}`),
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({
    data: mockMeHasData ? { id: mockUserId } : undefined,
    isPending: mockMePending,
    isError: mockMeError,
    refetch: mockRefetchMe,
  }),
  useMyPermissions: () => ({
    data: undefined,
    isPending: true,
    isError: false,
  }),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useUpdateSalesOrderMemo: () => {
    const { useMutation } = jest.requireActual('@tanstack/react-query');
    return useMutation({
      mutationFn: ({
        id,
        memo,
        expectedMemo,
      }: {
        id: string;
        memo: string;
        expectedMemo: string;
      }) => mockUpdateSalesOrder(id, { memo, expectedMemo }),
    });
  },
}));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: ReactNode }) => children,
  Can: ({
    children,
    anyOf,
  }: {
    children: ReactNode;
    anyOf?: readonly string[];
  }) =>
    !mockShowContact &&
    anyOf?.includes('cs.inquiry.read') &&
    anyOf.includes('fulfillment.order.read')
      ? null
      : children,
}));
jest.mock('./cs-fulfillment-work-panel', () => ({
  CsFulfillmentWorkPanel: () => <div aria-label="출고 작업 패널" />,
}));
jest.mock('./read-only-contact-log', () => ({
  ReadOnlyContactLog: () => <div aria-label="읽기 전용 연락 기록" />,
}));
jest.mock('./cs-record-timeline', () => ({
  CsRecordTimeline: () => <div aria-label="이 주문의 기록" />,
}));
jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: () => ({ data: new Map() }),
}));
jest.mock('@/lib/services/medusa-customers/queries', () => ({
  useMedusaOrderById: () => ({ data: null }),
}));
jest.mock('./order-fulfillment-section', () => ({
  OrderFulfillmentSection: ({
    onStartIntake,
  }: {
    onStartIntake?: (reason: 'order_edit') => void;
  }) => {
    const [held, setHeld] = jest.requireActual('react').useState(false);

    if (!mockShowHoldActions) return null;

    return held ? (
      <button type="button" onClick={() => onStartIntake?.('order_edit')}>
        CS 건도 접수
      </button>
    ) : (
      <button type="button" onClick={() => setHeld(true)}>
        발송 보류
      </button>
    );
  },
}));
jest.mock('./order-action-readiness.client', () => ({
  orderActionReadinessKey: (id: string) => ['cs-order-readiness', id],
  readOrderActionReadiness: (id: string) =>
    Promise.resolve({
      salesOrderId: id,
      checkedAt: '2026-12-22T00:00:00.000Z',
      actions: {
        cancel: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        recipient: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        line_composition: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        send_extra: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
      },
      shipHold: [],
    }),
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => () => '박직원',
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

function order(id = mockOrderId, memo = '기존 메모') {
  return {
    id,
    displayOrderNo: id,
    channelOrderId: id,
    salesChannel: 'medusa',
    status: 'confirmed',
    orderDate: '2026-11-27T03:00:00.000Z',
    memo,
    shippingAddress: {},
    lines: [],
    fulfillmentOrder: null,
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((success, failure) => {
    resolve = success;
    reject = failure;
  });

  return { promise, resolve, reject };
}

function show(
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } })
) {
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  return { ...view, client };
}

async function records() {
  return screen.findByRole('region', { name: '상담 기록' });
}

async function types() {
  return within(await records()).getByRole('group', { name: '기록 유형' });
}

beforeEach(() => {
  window.sessionStorage.clear();
  mockOrderId = 'so-1';
  mockUserId = 'user-a';
  mockShowContact = true;
  mockMeHasData = true;
  mockMePending = false;
  mockMeError = false;
  mockShowHoldActions = false;
  mockRefetchMe.mockReset();
  nextId = 0;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () =>
      `00000000-0000-4000-8000-${String((nextId += 1)).padStart(12, '0')}`,
  });
  mockGetSalesOrder
    .mockReset()
    .mockImplementation(async (id) => order(String(id)));
  mockUpdateSalesOrder.mockReset().mockResolvedValue({});
  mockPush.mockReset();
  mockReplace.mockReset();
  jest.mocked(orderCsClient.contacts).mockReset().mockResolvedValue([]);
  jest.mocked(orderCsClient.createContact).mockReset().mockResolvedValue();
});

it('보류 뒤 접수 칸을 새로 열면 화면과 초점을 그 칸으로 옮긴다', async () => {
  mockShowHoldActions = true;
  const scrollIntoView = jest.fn();
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = scrollIntoView;

  try {
    show();

    fireEvent.click(
      within(await types()).getByRole('button', { name: /^메모/ })
    );
    expect(screen.getByLabelText('메모 내용')).toBeTruthy();
    expect(screen.queryByRole('region', { name: '주문 상담 접수' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '발송 보류' }));
    fireEvent.click(screen.getByRole('button', { name: 'CS 건도 접수' }));

    const intake = await screen.findByRole('region', {
      name: '주문 상담 접수',
    });
    await waitFor(() =>
      expect(screen.getByLabelText<HTMLInputElement>('상담 제목').value).toBe(
        '발송 보류 · 주문 수정'
      )
    );
    await waitFor(() => expect(document.activeElement).toBe(intake));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('이미 열린 접수 칸도 보류 뒤 다시 찾아 초점을 옮긴다', async () => {
  mockShowHoldActions = true;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    show();

    fireEvent.click(
      within(await types()).getByRole('button', { name: /^상담 접수/ })
    );
    const intake = screen.getByRole('region', { name: '주문 상담 접수' });
    fireEvent.click(screen.getByRole('button', { name: '발송 보류' }));
    fireEvent.click(screen.getByRole('button', { name: 'CS 건도 접수' }));

    await waitFor(() => expect(document.activeElement).toBe(intake));
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('접수 초안을 쓰던 중 보류 뒤 돌아오면 글과 초점을 함께 보존한다', async () => {
  saveCsIntakeDraft({
    userId: 'user-a',
    orderId: 'so-1',
    intakeId: '11111111-1111-4111-8111-111111111111',
    subject: '작성 중인 제목',
    description: '작성 중인 내용',
    initialStatus: 'open',
    priority: 'normal',
    createdAt: 123,
    outcomeUnknown: false,
  });
  mockShowHoldActions = true;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    show();

    fireEvent.click(
      within(await types()).getByRole('button', { name: /^메모/ })
    );
    fireEvent.click(screen.getByRole('button', { name: '발송 보류' }));
    fireEvent.click(screen.getByRole('button', { name: 'CS 건도 접수' }));

    const intake = await screen.findByRole('region', {
      name: '주문 상담 접수',
    });
    expect(screen.getByLabelText<HTMLInputElement>('상담 제목').value).toBe(
      '작성 중인 제목'
    );
    expect(screen.getByLabelText<HTMLTextAreaElement>('처리 내용').value).toBe(
      '작성 중인 내용'
    );
    await waitFor(() => expect(document.activeElement).toBe(intake));
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('접수 칸으로 이동한 뒤 주문을 재조회해도 사용자의 초점을 뺏지 않는다', async () => {
  mockShowHoldActions = true;
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const scrollIntoView = jest.fn();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;

  try {
    const view = show();

    fireEvent.click(
      within(await types()).getByRole('button', { name: /^상담 접수/ })
    );
    fireEvent.click(screen.getByRole('button', { name: '발송 보류' }));
    fireEvent.click(screen.getByRole('button', { name: 'CS 건도 접수' }));
    const intake = screen.getByRole('region', { name: '주문 상담 접수' });
    await waitFor(() => expect(document.activeElement).toBe(intake));
    expect(scrollIntoView).toHaveBeenCalledTimes(1);

    const memoButton = within(await types()).getByRole('button', {
      name: /^메모/,
    });
    memoButton.focus();
    await act(async () => {
      await view.client.invalidateQueries({
        queryKey: ['cs', 'sales-order', 'so-1'],
      });
    });

    expect(mockGetSalesOrder).toHaveBeenCalledTimes(2);
    expect(document.activeElement).toBe(memoButton);
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('담당자 첫 조회가 실패하면 이유와 다시 확인을 보이고 기록 유형을 잠근다', async () => {
  mockMeHasData = false;
  mockMeError = true;
  show();

  expect(
    within(await types()).getByRole<HTMLButtonElement>('button', {
      name: /^통화/,
    }).disabled
  ).toBe(true);
  expect(screen.getByText('담당자를 확인할 수 없습니다.')).toBeTruthy();
  expect(screen.getByRole('button', { name: '담당자 다시 확인' })).toBeTruthy();
});

it('담당자를 다시 확인해 찾으면 기록 유형을 고를 수 있다', async () => {
  mockMeHasData = false;
  mockMeError = true;
  const view = show();

  await types();
  fireEvent.click(screen.getByRole('button', { name: '담당자 다시 확인' }));
  expect(mockRefetchMe).toHaveBeenCalledTimes(1);

  mockMeHasData = true;
  mockMeError = false;
  view.rerender(
    <QueryClientProvider client={view.client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  await waitFor(() =>
    expect(
      within(
        screen.getByRole('group', { name: '기록 유형' })
      ).getByRole<HTMLButtonElement>('button', { name: /^통화/ }).disabled
    ).toBe(false)
  );
});

it('담당자 조회 중에는 기록 유형을 기다려야 함을 알린다', async () => {
  mockMeHasData = false;
  mockMePending = true;
  show();

  await types();
  expect(screen.getByText('담당자를 확인하는 중…')).toBeTruthy();
  expect(
    within(await types()).getByRole<HTMLButtonElement>('button', {
      name: /^통화/,
    }).disabled
  ).toBe(true);
});

it('담당자를 이미 알면 재조회 실패 중에도 기록 유형을 계속 고를 수 있다', async () => {
  mockMeHasData = true;
  mockMeError = true;
  show();

  expect(
    within(await types()).getByRole<HTMLButtonElement>('button', {
      name: /^통화/,
    }).disabled
  ).toBe(false);
  expect(screen.queryByText('담당자를 확인할 수 없습니다.')).toBeNull();
});

it('결과 모름 연락에서 메모와 접수를 쓰고 같은 유형으로 돌아와 같은 ID를 확인한다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ response: { status: 502 } });
  show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '통화한 글' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
  await waitFor(() => {
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1);
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '다시 확인' })
        .disabled
    ).toBe(false);
  });
  const firstId = jest.mocked(orderCsClient.createContact).mock.calls[0][0].id;

  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));
  expect(screen.getByLabelText('메모 내용')).toBeTruthy();
  fireEvent.click(
    within(await types()).getByRole('button', { name: /^상담 접수/ })
  );
  expect(screen.getByRole('region', { name: '주문 상담 접수' })).toBeTruthy();

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(2)
  );
  expect(jest.mocked(orderCsClient.createContact).mock.calls[1][0].id).toBe(
    firstId
  );
});

it('연락 저장 중 메모로 옮겨도 성공 응답을 원 주문 초안에 반영한다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '통화한 글' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));

  await act(async () => pending.resolve(undefined));
  expect(loadContactDraft('user-a', 'so-1')).toBeNull();
});

it('연락 저장 중 메모로 옮긴 뒤 502가 나면 같은 요청을 확인할 수 있다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '통화한 글' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
  );
  const firstId = jest.mocked(orderCsClient.createContact).mock.calls[0][0].id;
  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));

  await act(async () => pending.reject({ response: { status: 502 } }));
  expect(loadContactDraft('user-a', 'so-1')?.requestId).toBe(firstId);
  expect(loadContactDraft('user-a', 'so-1')?.outcomeUnknown).toBe(true);
});

it('메모 저장 중 연락으로 옮겨도 성공 응답을 끝낸다', async () => {
  const pending = deferred<unknown>();
  let currentMemo = '기존 메모';
  mockGetSalesOrder.mockImplementation(async (id) =>
    order(String(id), currentMemo)
  );
  mockUpdateSalesOrder.mockReturnValueOnce(pending.promise);
  show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));
  fireEvent.change(screen.getByLabelText('메모 내용'), {
    target: { value: '새 메모' },
  });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  currentMemo = '새 메모';
  await act(async () => pending.resolve({}));
  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));

  await waitFor(() => {
    expect(screen.queryByText(/다른 사람이 메모를 먼저 바꿨습니다/)).toBeNull();
    expect(screen.getByLabelText<HTMLTextAreaElement>('메모 내용').value).toBe(
      '새 메모'
    );
    expect(
      screen.getByRole<HTMLButtonElement>('button', { name: '저장' }).disabled
    ).toBe(true);
  });
});

it('메모 저장 중 연락으로 옮긴 뒤 502가 나면 쓴 메모를 결과 확인 상태로 남긴다', async () => {
  const pending = deferred<unknown>();
  mockUpdateSalesOrder.mockReturnValueOnce(pending.promise);
  show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));
  fireEvent.change(screen.getByLabelText('메모 내용'), {
    target: { value: '새 메모' },
  });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  await act(async () => pending.reject({ response: { status: 502 } }));
  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));

  expect(screen.getByLabelText<HTMLTextAreaElement>('메모 내용').value).toBe(
    '새 메모'
  );
  expect(screen.getByRole('button', { name: '다시 읽어 확인' })).toBeTruthy();
});

it('주문 A 저장 응답은 A만 끝내고 B의 글을 건드리지 않는다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: 'A 통화' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));

  mockOrderId = 'so-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: 'B 통화' },
  });
  await act(async () => pending.resolve(undefined));

  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
    'B 통화'
  );
  expect(loadContactDraft('user-a', 'so-1')).toBeNull();
  expect(loadContactDraft('user-a', 'so-2')?.body).toBe('B 통화');
});

it('A에서 저장 중 B를 거쳐 A로 돌아와도 늦은 성공 응답이 A의 연락 칸을 푼다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);
  const page = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: 'A 통화' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
  );

  mockOrderId = 'so-2';
  view.rerender(page());
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  mockOrderId = 'so-1';
  view.rerender(page());
  await screen.findByRole('button', { name: '다시 확인' });
  await act(async () => pending.resolve(undefined));

  await waitFor(() => {
    expect(screen.queryByRole('button', { name: '다시 확인' })).toBeNull();
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('');
  });
  expect(loadContactDraft('user-a', 'so-1')).toBeNull();
});

it('담당자가 바뀐 뒤 앞 담당자의 늦은 응답은 새 화면과 저장소를 건드리지 않는다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '앞 담당자 글' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));

  mockUserId = 'user-b';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  await act(async () => pending.resolve(undefined));

  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('');
  expect(loadContactDraft('user-b', 'so-1')).toBeNull();
  expect(window.sessionStorage.getItem('cs-contact:user-a:so-1')).toBeNull();
});

it('메모의 늦은 응답은 주문 A에 새로 쓴 연락 초안을 덮지 않는다', async () => {
  const pending = deferred<unknown>();
  mockUpdateSalesOrder.mockReturnValueOnce(pending.promise);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);

  fireEvent.click(within(await types()).getByRole('button', { name: /^메모/ }));
  fireEvent.change(screen.getByLabelText('메모 내용'), {
    target: { value: '고친 메모' },
  });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));

  mockOrderId = 'so-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe('')
  );
  mockOrderId = 'so-1';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '새 통화 글' },
  });

  await act(async () => pending.resolve({}));
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
    '새 통화 글'
  );
  expect(loadContactDraft('user-a', 'so-1')?.body).toBe('새 통화 글');
});

it('목록에서 앞 연락을 확인한 뒤 새로 쓰는 글을 앞 응답이 지우지 않는다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const view = show();

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '앞 통화 글' },
  });
  fireEvent.click(screen.getByRole('button', { name: '남기기' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
  );
  const firstId = jest.mocked(orderCsClient.createContact).mock.calls[0][0].id;

  view.unmount();
  jest
    .mocked(orderCsClient.contacts)
    .mockResolvedValueOnce([{ id: firstId, body: '앞 통화 글' } as never]);
  show();
  fireEvent.click(await screen.findByRole('button', { name: '목록에서 확인' }));
  await waitFor(() => expect(loadContactDraft('user-a', 'so-1')).toBeNull());

  fireEvent.click(within(await types()).getByRole('button', { name: /^통화/ }));
  fireEvent.change(screen.getByLabelText('연락 내용'), {
    target: { value: '새 통화 글' },
  });
  const newRequestId = loadContactDraft('user-a', 'so-1')?.requestId;
  await act(async () => pending.resolve(undefined));

  expect(loadContactDraft('user-a', 'so-1')?.requestId).toBe(newRequestId);
  expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
    '새 통화 글'
  );
});

it('저장 중 화면을 나간 뒤 성공하면 남긴 연락의 결과 모름 초안을 지운다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const go = jest.fn();

  try {
    const view = show();
    fireEvent.click(
      within(await types()).getByRole('button', { name: /^통화/ })
    );
    fireEvent.change(screen.getByLabelText('연락 내용'), {
      target: { value: '저장 중인 글' },
    });
    fireEvent.click(screen.getByRole('button', { name: '남기기' }));
    await waitFor(() =>
      expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
    );

    guardedNavigate(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(loadContactDraft('user-a', 'so-1')?.outcomeUnknown).toBe(true);
    view.unmount();
    await act(async () => pending.resolve(undefined));
    expect(loadContactDraft('user-a', 'so-1')).toBeNull();
  } finally {
    confirm.mockRestore();
  }
});

it('저장 중 화면을 나간 뒤 첫 403 거절이 오면 연락 초안을 지운다', async () => {
  const pending = deferred<void>();
  jest.mocked(orderCsClient.createContact).mockReturnValueOnce(pending.promise);
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const go = jest.fn();

  try {
    const view = show();
    fireEvent.click(
      within(await types()).getByRole('button', { name: /^통화/ })
    );
    fireEvent.change(screen.getByLabelText('연락 내용'), {
      target: { value: '거절된 글' },
    });
    fireEvent.click(screen.getByRole('button', { name: '남기기' }));
    await waitFor(() =>
      expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
    );

    guardedNavigate(go);
    expect(go).toHaveBeenCalledTimes(1);
    view.unmount();
    await act(async () => pending.reject({ response: { status: 403 } }));
    expect(loadContactDraft('user-a', 'so-1')).toBeNull();
  } finally {
    confirm.mockRestore();
  }
});

it('정체 보드 메모의 옛 응답이 돌아와 고친 새 글을 지우지 않는다', async () => {
  const pending = deferred<unknown>();
  mockUpdateSalesOrder.mockReturnValueOnce(pending.promise);
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  function BoardHost({ visible }: { visible: boolean }) {
    const { drafts, setDraft } = useBoardDrafts('user-a');
    const draft = drafts['so-1']?.memo ?? null;
    const changeMemo = (memo: MemoDraft | null, expected?: MemoDraft) => {
      let applied = false;
      setDraft('so-1', (current) => {
        const next = withMemo(current, memo, expected);
        applied = next !== current;
        return next;
      });
      return applied;
    };

    return (
      <QueryClientProvider client={client}>
        {visible && (
          <MemoEditor
            salesOrderId="so-1"
            memo="기존 메모"
            draft={draft}
            onDraft={changeMemo}
          />
        )}
      </QueryClientProvider>
    );
  }

  const view = render(<BoardHost visible />);
  fireEvent.click(screen.getByRole('button', { name: '고치기' }));
  fireEvent.change(screen.getByLabelText('메모 내용'), {
    target: { value: '첫 메모' },
  });
  fireEvent.click(screen.getByRole('button', { name: '저장' }));
  await waitFor(() => expect(mockUpdateSalesOrder).toHaveBeenCalledTimes(1));

  view.rerender(<BoardHost visible={false} />);
  view.rerender(<BoardHost visible />);
  fireEvent.change(screen.getByLabelText('메모 내용'), {
    target: { value: '둘째 메모' },
  });
  await act(async () => pending.resolve({}));

  expect(screen.getByLabelText<HTMLTextAreaElement>('메모 내용').value).toBe(
    '둘째 메모'
  );
});

it('새로고침 뒤 연락과 접수 초안을 첫 유형 단추에 함께 표시한다', async () => {
  saveContactDraft('user-a', 'so-1', {
    ...emptyContactDraft(),
    outcome: 'reached',
    body: '적던 글',
  });
  saveCsIntakeDraft({
    userId: 'user-a',
    orderId: 'so-1',
    intakeId: '11111111-1111-4111-8111-111111111111',
    subject: '배송 확인',
    description: '적던 접수',
    initialStatus: 'open',
    priority: 'normal',
    createdAt: 123,
    outcomeUnknown: false,
  });
  show();

  const group = await types();
  expect(
    within(group).getByRole('button', { name: /통화.*적던 글 있음/ })
  ).toBeTruthy();
  expect(
    within(group).getByRole('button', { name: /상담 접수.*적던 글 있음/ })
  ).toBeTruthy();
});

it('A 초안을 연 뒤 B의 결과 모름 초안도 같은 ID로 되살려 확인한다', async () => {
  saveContactDraft('user-a', 'so-1', {
    ...emptyContactDraft(),
    outcome: 'reached',
    body: 'A에서 적던 글',
  });
  const requestId = crypto.randomUUID();
  saveContactDraft('user-a', 'so-2', {
    requestId,
    outcome: 'messaged',
    body: 'B에서 보낸 글',
    followUpOn: '',
    outcomeUnknown: true,
    sent: { outcome: 'messaged', body: 'B에서 보낸 글', followUpOn: null },
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);

  await waitFor(() =>
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
      'A에서 적던 글'
    )
  );
  mockOrderId = 'so-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
      'B에서 보낸 글'
    );
    expect(screen.getByRole('button', { name: '다시 확인' })).toBeTruthy();
  });
  fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
  );
  expect(jest.mocked(orderCsClient.createContact).mock.calls[0][0].id).toBe(
    requestId
  );
});

it('연락 권한 확인이 늦어도 저장소의 결과 모름 ID를 유형 선택으로 바꾸지 않는다', async () => {
  const requestId = crypto.randomUUID();
  saveContactDraft('user-a', 'so-1', {
    requestId,
    outcome: 'reached',
    body: '앞에 보낸 글',
    followUpOn: '',
    outcomeUnknown: true,
    sent: { outcome: 'reached', body: '앞에 보낸 글', followUpOn: null },
  });
  mockShowContact = false;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = show(client);

  const group = await types();
  expect(
    within(group).getByRole<HTMLButtonElement>('button', { name: /^부재/ })
      .disabled
  ).toBe(true);
  fireEvent.click(within(group).getByRole('button', { name: /^통화/ }));
  expect(loadContactDraft('user-a', 'so-1')?.requestId).toBe(requestId);

  mockShowContact = true;
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));
  await waitFor(() =>
    expect(orderCsClient.createContact).toHaveBeenCalledTimes(1)
  );
  expect(jest.mocked(orderCsClient.createContact).mock.calls[0][0].id).toBe(
    requestId
  );
});

it('유형을 고를 때 저장소가 막히면 복구할 수 없다는 안내를 보인다', async () => {
  show();
  const setItem = jest
    .spyOn(Storage.prototype, 'setItem')
    .mockImplementation(() => {
      throw new Error('storage unavailable');
    });

  try {
    fireEvent.click(
      within(await types()).getByRole('button', { name: /^통화/ })
    );
    expect(screen.getByText(/초안을 보관하지 못했습니다/)).toBeTruthy();
  } finally {
    setItem.mockRestore();
  }
});

it.each([
  ['보내지 않은 글', false, false],
  ['결과 모름 글', true, true],
  ['목록에 없음 뒤 같은 ID 글', false, true],
])(
  '화면을 나가면 %s의 저장소 보존 여부를 지킨다',
  async (_label, unknown, keepRequestId) => {
    saveContactDraft('user-a', 'so-1', {
      ...emptyContactDraft(),
      requestId: 'same-id',
      outcome: 'reached',
      body: '통화한 글',
      outcomeUnknown: unknown,
      keepRequestId,
      ...(unknown
        ? {
            sent: {
              outcome: 'reached' as const,
              body: '통화한 글',
              followUpOn: null,
            },
          }
        : {}),
    });
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
    const go = jest.fn();

    try {
      show();
      await waitFor(() =>
        expect(screen.getByLabelText<HTMLInputElement>('연락 내용').value).toBe(
          '통화한 글'
        )
      );
      guardedNavigate(go);
      expect(go).toHaveBeenCalledTimes(1);
      expect(loadContactDraft('user-a', 'so-1') !== null).toBe(
        unknown || keepRequestId
      );
    } finally {
      confirm.mockRestore();
    }
  }
);

it('첫 저장이 403으로 거절된 뒤 화면을 나가면 연락 초안을 지운다', async () => {
  jest
    .mocked(orderCsClient.createContact)
    .mockRejectedValueOnce({ response: { status: 403 } });
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
  const go = jest.fn();

  try {
    show();
    fireEvent.click(
      within(await types()).getByRole('button', { name: /^통화/ })
    );
    fireEvent.change(screen.getByLabelText('연락 내용'), {
      target: { value: '통화한 글' },
    });
    fireEvent.click(screen.getByRole('button', { name: '남기기' }));
    await waitFor(() => {
      expect(orderCsClient.createContact).toHaveBeenCalledTimes(1);
      expect(loadContactDraft('user-a', 'so-1')?.outcomeUnknown).toBe(false);
      expect(
        screen.getByLabelText<HTMLInputElement>('연락 내용').disabled
      ).toBe(false);
    });

    guardedNavigate(go);
    expect(go).toHaveBeenCalledTimes(1);
    expect(loadContactDraft('user-a', 'so-1')).toBeNull();
  } finally {
    confirm.mockRestore();
  }
});
