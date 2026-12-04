/**
 * @jest-environment jsdom
 */
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CsOrderLookup, { CsOrderSearch } from './index';

const mockGetSalesOrders = jest.fn<Promise<unknown>, unknown[]>();
const mockGetSalesOrder = jest.fn<Promise<unknown>, unknown[]>();
let mockSearchParams = '';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    salesOrders: {
      getSalesOrders: (...args: unknown[]) => mockGetSalesOrders(...args),
      getSalesOrder: (...args: unknown[]) => mockGetSalesOrder(...args),
    },
  },
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearchParams),
}));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => children,
  Can: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/features/order/stall-board/cs/contact-log', () => ({
  ContactLog: ({
    salesOrderId,
    draft,
    onDraft,
  }: {
    salesOrderId: string;
    draft: {
      requestId: string;
      outcome: null;
      body: string;
      followUpOn: string;
    };
    onDraft: (draft: {
      requestId: string;
      outcome: null;
      body: string;
      followUpOn: string;
    }) => void;
  }) => (
    <input
      aria-label="임시 연락 내용"
      data-order-id={salesOrderId}
      value={draft.body}
      onChange={(event) => onDraft({ ...draft, body: event.target.value })}
    />
  ),
}));
jest.mock('@/features/order/stall-board/cs/memo-editor', () => ({
  MemoEditor: ({
    salesOrderId,
    draft,
    onDraft,
  }: {
    salesOrderId: string;
    draft: { text: string; base: string } | null;
    onDraft: (draft: { text: string; base: string } | null) => void;
  }) => (
    <div>
      <button type="button" onClick={() => onDraft({ text: '', base: '' })}>
        메모 적기
      </button>
      {draft && (
        <input
          aria-label="임시 메모 내용"
          data-order-id={salesOrderId}
          value={draft.text}
          onChange={(event) => onDraft({ ...draft, text: event.target.value })}
        />
      )}
    </div>
  ),
}));
jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: () => ({ data: new Map() }),
}));
jest.mock('@/lib/services/medusa-customers/queries', () => ({
  useMedusaOrderById: () => ({ data: null }),
}));
jest.mock('./order-fulfillment-section', () => ({
  OrderFulfillmentSection: () => null,
}));

function showSearch() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderSearch />
    </QueryClientProvider>
  );
}

beforeEach(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'draft-id',
  });
  mockSearchParams = '';
  mockGetSalesOrders.mockReset();
  mockGetSalesOrder.mockReset();
  mockGetSalesOrders.mockResolvedValue({
    data: [
      {
        id: 'so-1',
        displayOrderNo: '20261127-1001',
        channelOrderId: 'order_123',
        salesChannel: 'medusa',
        customerName: '주문자',
        customerPhone: '010-0000-1234',
        shippingAddress: JSON.stringify({
          recipientName: '받는분',
          phone: '010-1111-2222',
        }),
      },
    ],
    total: 1,
    page: 1,
    limit: 20,
    totalPages: 1,
  });
});

it.each([
  ['주문번호', 'orderNo', '20261127-1001'],
  ['받는 분', 'receiver', '받는분'],
  ['연락처', 'phone', '2222'],
])('%s로 찾고 CS 상세로 연다', async (label, type, keyword) => {
  showSearch();

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: type },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: keyword },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      keyword,
      keywordType: type,
      limit: 20,
      offset: 0,
    });
  });

  const link = await screen.findByRole('link', { name: /20261127-1001/ });
  expect(link.getAttribute('href')).toBe(
    '/cs?orderId=so-1&orderNo=20261127-1001'
  );
  expect(link.textContent).toContain('아몬드영 (자사몰)');
});

it('빈 검색어는 보내지 않고 조회 실패를 다시 시도할 수 있다', async () => {
  mockGetSalesOrders.mockRejectedValueOnce(new Error('offline'));
  showSearch();

  expect(
    screen.getByRole('button', { name: '찾기' }).hasAttribute('disabled')
  ).toBe(true);
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: 'A-1' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText('주문을 찾지 못했어요.');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('link', { name: /20261127-1001/ });
  expect(mockGetSalesOrders).toHaveBeenCalledTimes(2);
});

it.each([
  ['문자열', 'unknown_channel'],
  ['객체', { name: 'unknown_channel', type: 'MARKETPLACE' }],
])(
  '알 수 없는 %s 채널의 원문을 검색 결과에 노출하지 않는다',
  async (_kind, salesChannel) => {
    mockGetSalesOrders.mockResolvedValueOnce({
      data: [
        {
          id: 'so-1',
          displayOrderNo: '20261127-1001',
          channelOrderId: 'order_123',
          salesChannel,
        },
      ],
      total: 1,
    });
    showSearch();

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '20261127-1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const link = await screen.findByRole('link', { name: /20261127-1001/ });
    expect(link.textContent).toContain('채널 확인 필요');
    expect(link.textContent).not.toContain('unknown_channel');
  }
);

it('CS 상세에서 주문내역의 조건부 조치와 반품 진행 내역으로 잇는다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    orderDate: '2026-11-27T03:00:00.000Z',
    salesChannel: 'medusa',
    status: 'confirmed',
    totalAmount: 1000,
    shippingFee: 0,
    shippingAddress: '{}',
    lines: [],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect(await screen.findByText('아몬드영 (자사몰)')).toBeTruthy();
  expect(
    screen
      .getByRole('link', { name: '주문내역에서 가능한 조치 확인' })
      .getAttribute('href')
  ).toBe('/order/history?orderNo=order_123');
  expect(
    screen
      .getByRole('link', { name: '반품·교환 진행 내역' })
      .getAttribute('href')
  ).toBe('/cs/return-exchange?q=order_123');
  expect(
    screen.getByText(
      '취소·메모·반품 접수는 주문 상태와 권한에 따라 표시됩니다.'
    )
  ).toBeTruthy();
  expect(screen.queryByText('내부 주문 ID')).toBeNull();

  const search = within(
    screen.getByRole('complementary', { name: '다른 주문 찾기' })
  );
  fireEvent.change(search.getByLabelText('검색어'), {
    target: { value: '다음 주문' },
  });
  fireEvent.click(search.getByRole('button', { name: '찾기' }));

  expect(
    await search.findByRole('link', { name: /20261127-1001/ })
  ).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'CS 주문조회' })).toBeTruthy();
});

it('상담 중 다른 주문을 열어도 작성 중인 연락과 메모가 주문마다 분리된다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(async (id) => ({
    id,
    displayOrderNo: id,
    channelOrderId: id,
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [],
    fulfillmentOrder: null,
  }));

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  const first = await screen.findByRole('textbox', { name: '임시 연락 내용' });
  fireEvent.change(first, { target: { value: '첫 주문의 연락 내용' } });
  fireEvent.click(screen.getByRole('button', { name: '메모 적기' }));
  fireEvent.change(screen.getByRole('textbox', { name: '임시 메모 내용' }), {
    target: { value: '첫 주문의 메모' },
  });

  mockSearchParams = 'orderId=so-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(
      screen
        .getByRole('textbox', { name: '임시 연락 내용' })
        .getAttribute('data-order-id')
    ).toBe('so-2');
  });
  expect(
    (
      screen.getByRole('textbox', {
        name: '임시 연락 내용',
      }) as HTMLInputElement
    ).value
  ).toBe('');
  expect(screen.queryByRole('textbox', { name: '임시 메모 내용' })).toBeNull();

  mockSearchParams = 'orderId=so-1';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(
      screen
        .getByRole('textbox', { name: '임시 연락 내용' })
        .getAttribute('data-order-id')
    ).toBe('so-1');
  });
  expect(
    (
      screen.getByRole('textbox', {
        name: '임시 연락 내용',
      }) as HTMLInputElement
    ).value
  ).toBe('첫 주문의 연락 내용');
  expect(
    (
      screen.getByRole('textbox', {
        name: '임시 메모 내용',
      }) as HTMLInputElement
    ).value
  ).toBe('첫 주문의 메모');
});

it('같은 상품의 두 줄 중 URL의 실제 라인 ID 한 줄만 강조한다', async () => {
  mockSearchParams = 'orderId=so-1&lineId=line-b';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    orderDate: '2026-11-27T03:00:00.000Z',
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [
      {
        id: 'line-a',
        variantId: 'same',
        productName: '같은 상품',
        quantity: 1,
      },
      {
        id: 'line-b',
        variantId: 'same',
        productName: '같은 상품',
        quantity: 2,
      },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await screen.findByRole('status');
  const selected = view.container.querySelectorAll(
    '[data-cs-target-line="true"]'
  );

  expect(selected).toHaveLength(1);
  expect(selected[0].textContent).toContain('2');
});

it('다른 주문의 라인 ID는 고르지 않고 내부 ID도 오류 화면에 보이지 않는다', async () => {
  mockSearchParams = 'orderId=so-1&lineId=other-order-line';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    channelOrderId: 'order_123',
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [
      { id: 'line-a', variantId: 'same', productName: '상품', quantity: 1 },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect((await screen.findByRole('alert')).textContent).toContain(
    '확인하지 못했습니다'
  );
  expect(
    view.container.querySelector('[data-cs-target-line="true"]')
  ).toBeNull();
  expect(view.container.textContent).not.toContain('other-order-line');

  mockSearchParams = 'orderId=wrong-order';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect(
    await screen.findByText(
      '주문을 찾을 수 없습니다. 주문번호를 다시 확인해 주세요.'
    )
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain('wrong-order');
});
