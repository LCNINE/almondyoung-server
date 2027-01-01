/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import CSManagementClient from './cs-management.client';

const mockGet = jest.fn<Promise<unknown>, [string]>();
let mockOrderLoading = false;
let mockCan: { status: string; allowed?: boolean };

jest.mock('next/navigation', () => ({ usePathname: () => '/cs/management' }), {
  virtual: true,
});
jest.mock(
  'next/link',
  () => ({
    __esModule: true,
    default: ({
      href,
      children,
    }: {
      href: string;
      children: React.ReactNode;
    }) => <a href={href}>{children}</a>,
  }),
  { virtual: true }
);
jest.mock('@/features/cs/order-lookup', () => ({
  __esModule: true,
  default: ({ rightRail }: { rightRail: React.ReactNode }) => (
    <div>
      {mockOrderLoading ? '주문 로딩 중' : '모의 주문 상세'}
      {rightRail}
    </div>
  ),
  CsOrderSearch: ({ rightContent }: { rightContent: React.ReactNode }) => (
    <div>{rightContent}</div>
  ),
}));
jest.mock('@/lib/api/client', () => ({
  client: { get: (url: string) => mockGet(url) },
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'operator-me' } }),
}));
jest.mock('@/hooks/use-permission', () => ({
  useCan: () => mockCan,
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string) =>
    id === 'operator-me' ? '내 이름' : '다른 작업자',
}));

const result = {
  data: [
    {
      id: 'case-1',
      status: 'open',
      subject: '합성 상담 1',
      createdAt: '2026-12-17T00:00:00Z',
      createdBy: 'operator-me',
      contactReason: null,
      linkedOrders: [{ id: 'order-1', orderNo: 'TEST-1' }],
    },
  ],
  total: 51,
  nextCursor: 'next-page',
  createdByOptions: ['operator-me'],
  orderLinksAvailable: true,
};

function show() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CSManagementClient />
    </QueryClientProvider>
  );
  return { view, client };
}

beforeEach(() => {
  mockGet.mockReset();
  mockOrderLoading = false;
  mockCan = { status: 'ready', allowed: true };
});

it('전체 CS 기록을 날짜와 함께 찾고 유형·쪽을 바꾼다', async () => {
  mockGet.mockResolvedValue({ data: result });
  show();

  await waitFor(() => expect(mockGet).toHaveBeenCalled());
  const firstUrl = String(mockGet.mock.calls[0][0]);
  expect(firstUrl).toContain('/cs-cases/search?');
  expect(firstUrl).toMatch(/from=\d{4}-\d{2}-\d{2}/);
  expect(firstUrl).toMatch(/to=\d{4}-\d{2}-\d{2}/);
  expect(await screen.findByText('총 51건')).toBeTruthy();
  expect(screen.getByText('문의 사유: 미분류')).toBeTruthy();

  fireEvent.change(screen.getByRole('combobox', { name: '문의 유형' }), {
    target: { value: 'unclassified' },
  });
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('contactReason=unclassified')
    )
  );

  fireEvent.click(await screen.findByRole('button', { name: '다음 쪽' }));
  await waitFor(() =>
    expect(mockGet).toHaveBeenCalledWith(
      expect.stringContaining('cursor=next-page')
    )
  );
  expect(await screen.findByText('2쪽')).toBeTruthy();
});

it('사례에서 주문과 해당 사례를 열 때 목록의 조건·쪽이 그대로다', async () => {
  mockGet.mockResolvedValue({ data: result });
  const { view, client } = show();
  fireEvent.change(await screen.findByRole('combobox', { name: '문의 유형' }), {
    target: { value: 'unclassified' },
  });
  fireEvent.click(await screen.findByRole('button', { name: '다음 쪽' }));

  const orderLink = await screen.findByRole('link', { name: /TEST-1/ });
  expect(orderLink.getAttribute('href')).toContain('csCaseId=case-1');

  mockOrderLoading = true;
  view.rerender(
    <QueryClientProvider client={client}>
      <CSManagementClient />
    </QueryClientProvider>
  );
  expect(screen.getByText('주문 로딩 중')).toBeTruthy();
  expect(screen.getByText('2쪽')).toBeTruthy();
  expect(
    screen.getByRole<HTMLSelectElement>('combobox', { name: '문의 유형' }).value
  ).toBe('unclassified');

  mockOrderLoading = false;
  view.rerender(
    <QueryClientProvider client={client}>
      <CSManagementClient />
    </QueryClientProvider>
  );
  expect(screen.getByText('2쪽')).toBeTruthy();
});

it('연결 주문 없음과 여러 주문 선택을 구분한다', async () => {
  mockGet.mockResolvedValue({
    data: {
      ...result,
      data: [
        { ...result.data[0], id: 'case-none', linkedOrders: [] },
        {
          ...result.data[0],
          id: 'case-many',
          linkedOrders: [
            { id: 'order-1', orderNo: 'TEST-1' },
            { id: 'order-2', orderNo: 'TEST-2' },
          ],
        },
      ],
    },
  });
  show();

  expect(await screen.findByText('연결 주문 없음')).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: '연결 주문 2개 중 고르기' })
  );
  expect(
    screen.getByRole('link', { name: 'TEST-2 열기' }).getAttribute('href')
  ).toContain('csCaseId=case-many');
});

it('주문 읽기 권한이 없으면 연결 주문 없음이라고 단정하지 않는다', async () => {
  mockGet.mockResolvedValue({
    data: {
      ...result,
      orderLinksAvailable: false,
      data: [{ ...result.data[0], linkedOrders: [] }],
    },
  });
  show();

  expect(await screen.findByText(/주문 조회 권한이 필요합니다/)).toBeTruthy();
  expect(screen.queryByText('연결 주문 없음')).toBeNull();
});

it('새로 고침이 실패하면 받아 둔 목록을 남기고 이전 결과라고 알린다', async () => {
  mockGet.mockResolvedValueOnce({ data: result });
  show();
  expect(await screen.findByText('총 51건')).toBeTruthy();

  mockGet.mockRejectedValue(new Error('read failed'));
  fireEvent.click(screen.getByRole('button', { name: '새로 고침' }));

  expect(
    await screen.findByText(/아래는 마지막으로 읽은 목록입니다/)
  ).toBeTruthy();
  expect(screen.getByText('합성 상담 1')).toBeTruthy();
});

it('권한을 확인하는 동안에는 권한이 없다고 알리지 않는다', () => {
  mockCan = { status: 'loading' };
  show();

  expect(screen.queryByText(/CS 조회 권한이 필요합니다/)).toBeNull();
  expect(screen.getByText('전체 CS 기록을 준비하는 중…')).toBeTruthy();
  expect(mockGet).not.toHaveBeenCalled();
});

it('권한이 없는 것이 확인되면 필요한 권한을 알린다', () => {
  mockCan = { status: 'ready', allowed: false };
  show();

  expect(screen.getByText(/CS 조회 권한이 필요합니다/)).toBeTruthy();
});

it('권한을 읽지 못하면 준비 중이나 권한 없음으로 적지 않는다', () => {
  mockCan = { status: 'error' };
  show();

  expect(screen.getByText(/권한을 확인하지 못했습니다/)).toBeTruthy();
  expect(screen.queryByText(/CS 조회 권한이 필요합니다/)).toBeNull();
});
