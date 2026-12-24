/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LinkedCsCasePanel } from './linked-cs-case-panel';

const mockGetCsCaseBrief = jest.fn();
jest.mock('./cs-case.client', () => ({
  getCsCaseBrief: (...args: unknown[]) => mockGetCsCaseBrief(...args),
}));

beforeEach(() => mockGetCsCaseBrief.mockReset());

it('통합 목록에서 연 CS 건도 중요 표시를 상세에 남긴다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-a',
    status: 'open',
    subject: '상담 제목',
    description: null,
    priority: 'high',
    contactReason: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-a')}
        requestedCaseId="case-a"
        showPicker={false}
      />
    </QueryClientProvider>
  );

  expect(await screen.findByText('중요')).toBeTruthy();
  expect(screen.queryByRole('button', { name: 'CS 건 1' })).toBeNull();
});

const timeline = (orderId: string, caseId: string) => [
  {
    id: 'link-1',
    relationName: 'related_to',
    direction: 'outbound' as const,
    source: { type: 'sales_order', id: orderId, externalRef: null },
    target: { type: 'cs_case', id: caseId, externalRef: null },
    linkedEntity: { type: 'cs_case', id: caseId, externalRef: null },
    metadata: {},
    occurredAt: '',
    createdAt: '',
  },
];

it('주문에서 확인된 CS 건을 고를 때만 상세를 읽고 주문을 바꾸면 이전 건을 숨긴다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-a',
    status: 'pending',
    subject: '배송지 확인',
    description: null,
    priority: 'high',
    contactReason: null,
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-a')}
      />
    </QueryClientProvider>
  );

  expect(mockGetCsCaseBrief).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'CS 건 1' }));
  expect((await screen.findAllByText('배송지 확인')).length).toBeGreaterThan(0);
  expect(
    screen.getByRole('button', { name: /배송지 확인.*중요/ })
  ).toBeTruthy();
  expect(screen.getByTitle('배송지 확인').className).toContain('truncate');
  expect(screen.getByText('중요')).toBeTruthy();
  expect(screen.getByText('상태: 대기')).toBeTruthy();
  expect(screen.getByText('문의 사유: 사유 없음')).toBeTruthy();
  expect(mockGetCsCaseBrief).toHaveBeenCalledWith('case-a');
  expect(view.container.textContent).not.toContain('case-a');

  view.rerender(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-b"
        timeline={timeline('order-b', 'case-b')}
      />
    </QueryClientProvider>
  );

  await waitFor(() =>
    expect(screen.queryAllByText('배송지 확인')).toHaveLength(0)
  );
  expect(mockGetCsCaseBrief).toHaveBeenCalledTimes(1);
});

it('새 코드값을 모르는 연결 건도 사유만 알 수 없음으로 표시한다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-a',
    status: 'open',
    subject: '합성 상담',
    description: null,
    priority: 'normal',
    contactReason: 'unrecognized',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-a')}
        requestedCaseId="case-a"
      />
    </QueryClientProvider>
  );

  expect(await screen.findByText('문의 사유: 알 수 없는 사유')).toBeTruthy();
  expect(screen.getByText('상태: 처리 중')).toBeTruthy();
});

it('연결된 CS 건 조회 실패 뒤 같은 건을 다시 읽을 수 있다', async () => {
  mockGetCsCaseBrief
    .mockRejectedValueOnce(new Error('일시적인 조회 실패'))
    .mockResolvedValueOnce({
      id: 'case-retry',
      status: 'open',
      subject: '처리 확인',
      description: null,
      priority: 'normal',
    });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-retry"
        timeline={timeline('order-retry', 'case-retry')}
      />
    </QueryClientProvider>
  );

  fireEvent.click(screen.getByRole('button', { name: 'CS 건 1' }));
  fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));

  expect((await screen.findAllByText('처리 확인')).length).toBeGreaterThan(0);
  expect(mockGetCsCaseBrief).toHaveBeenCalledTimes(2);
});

it('연결 정보가 빠진 응답을 연결 건 없음으로 단정하지 않는다', () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel orderId="order-old" timeline={undefined} />
    </QueryClientProvider>
  );

  expect(
    screen.getByText('연결된 CS 건 정보를 확인할 수 없습니다.')
  ).toBeTruthy();
  expect(screen.queryByText('연결된 CS 건이 없습니다.')).toBeNull();
  expect(mockGetCsCaseBrief).not.toHaveBeenCalled();
});

it('새 접수 성공 후 주문 연결 건이 확인되면 해당 CS 건을 자동 선택한다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-new',
    status: 'closed',
    subject: '처리 완료',
    description: null,
    priority: 'normal',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-new')}
        requestedCaseId="case-new"
      />
    </QueryClientProvider>
  );

  expect((await screen.findAllByText('처리 완료')).length).toBeGreaterThan(0);
  expect(mockGetCsCaseBrief).toHaveBeenCalledWith('case-new');
});

it('제목이 가려졌으면 연결 건 단추에는 번호만 남긴다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-masked',
    status: 'open',
    subject: '[가림]',
    description: null,
    priority: 'normal',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-masked')}
      />
    </QueryClientProvider>
  );

  fireEvent.click(screen.getByRole('button', { name: 'CS 건 1' }));
  await screen.findByText('상태: 처리 중');

  const button = screen.getByRole('button', { name: 'CS 건 1' });
  expect(button.textContent).toBe('CS 건 1');
  expect(button.querySelector('[title]')).toBeNull();
});

it('별표가 있는 정상 제목은 연결 건 단추에 그대로 보인다', async () => {
  mockGetCsCaseBrief.mockResolvedValue({
    id: 'case-star',
    status: 'open',
    subject: '5*5 사이즈 문의',
    description: null,
    priority: 'normal',
  });
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <QueryClientProvider client={client}>
      <LinkedCsCasePanel
        orderId="order-a"
        timeline={timeline('order-a', 'case-star')}
      />
    </QueryClientProvider>
  );

  fireEvent.click(screen.getByRole('button', { name: 'CS 건 1' }));
  await screen.findByText('상태: 처리 중');

  expect(screen.getByRole('button', { name: '5*5 사이즈 문의' })).toBeTruthy();
  expect(screen.getByTitle('5*5 사이즈 문의')).toBeTruthy();
});
