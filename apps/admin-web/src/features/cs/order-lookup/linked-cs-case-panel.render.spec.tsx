/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { LinkedCsCasePanel } from './linked-cs-case-panel';

const mockGetCsCaseBrief = jest.fn();
jest.mock('./cs-case.client', () => ({
  getCsCaseBrief: (...args: unknown[]) => mockGetCsCaseBrief(...args),
}));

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
  expect(await screen.findByText('배송지 확인')).toBeTruthy();
  expect(screen.getByText('상태: 대기')).toBeTruthy();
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

  await waitFor(() => expect(screen.queryByText('배송지 확인')).toBeNull());
  expect(mockGetCsCaseBrief).toHaveBeenCalledTimes(1);
});
