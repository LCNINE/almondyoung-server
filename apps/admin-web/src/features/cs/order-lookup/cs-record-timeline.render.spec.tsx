/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { useCan } from '@/hooks/use-permission';
import { useOrderContacts } from '@/lib/services/orders/order-cs';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { CsRecordTimeline } from './cs-record-timeline';

jest.mock('@/hooks/use-permission', () => ({ useCan: jest.fn() }));
jest.mock('@/lib/services/orders/order-cs', () => ({
  useOrderContacts: jest.fn(),
}));
jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));
jest.mock('./linked-cs-case-panel', () => ({
  LinkedCsCasePanel: ({ requestedCaseId }: { requestedCaseId: string }) => (
    <div aria-label="연결된 CS 건">{requestedCaseId}</div>
  ),
}));

const contacts = jest.mocked(useOrderContacts);
const workView = jest.mocked(useOrderWorkView);
const can = jest.mocked(useCan);

const timeline = [
  {
    id: 'link-a',
    relationName: 'opened_for_sales_order',
    direction: 'inbound' as const,
    source: { type: 'cs_case', id: 'case-a', externalRef: null },
    target: { type: 'sales_order', id: 'order-a', externalRef: null },
    linkedEntity: { type: 'cs_case', id: 'case-a', externalRef: null },
    metadata: {},
    occurredAt: '2026-12-24T02:00:00.000Z',
    createdAt: '2026-12-24T02:00:00.000Z',
  },
];

beforeEach(() => {
  can.mockReset();
  contacts.mockReset();
  workView.mockReset();
  can.mockReturnValue({ status: 'ready', allowed: true } as ReturnType<
    typeof useCan
  >);
  contacts.mockReturnValue({
    data: [
      {
        id: 'contact-a',
        at: '2026-12-24T01:00:00.000Z',
        authorId: 'operator-a',
        outcome: 'reached',
        body: '연락 내용',
        followUpOn: null,
      },
    ],
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderContacts>);
  workView.mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'contact:contact-a',
              at: '2026-12-24T01:00:00.000Z',
              actorId: 'operator-a',
              type: 'consult',
              done: true,
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
});

it('현재 메모를 위에 두고 같은 연락을 한 줄만 보이며 CS 건은 누를 때 연다', () => {
  render(
    <CsRecordTimeline orderId="order-a" memo="현재 메모" timeline={timeline} />
  );

  const region = screen.getByRole('region', { name: '이 주문의 기록' });
  expect(region.textContent?.indexOf('현재 메모')).toBeLessThan(
    region.textContent?.indexOf('연락 내용') ?? 0
  );
  expect(screen.getAllByText('연락 내용')).toHaveLength(1);
  expect(screen.queryByLabelText('연결된 CS 건')).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '이 CS 건 열기' }));
  expect(screen.getByLabelText('연결된 CS 건').textContent).toBe('case-a');
});

it('연락 조회 실패에는 처리 기록의 연락 줄과 실패 안내를 함께 보인다', () => {
  contacts.mockReturnValue({
    data: undefined,
    isError: true,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderContacts>);

  render(<CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />);

  expect(screen.getByRole('alert').textContent).toContain(
    '일부 기록을 읽지 못했습니다'
  );
  expect(
    screen.getByRole('list', { name: '이 주문의 기록 목록' }).textContent
  ).toContain('상담');
  expect(screen.queryByText('기록이 없습니다.')).toBeNull();
});

it('다시 연락할 날은 합친 목록의 첫 줄이 아닌 최신 연락에 붙인다', () => {
  contacts.mockReturnValue({
    data: [
      {
        id: 'contact-a',
        at: '2026-12-24T01:00:00.000Z',
        authorId: 'operator-a',
        outcome: 'reached',
        body: '연락 내용',
        followUpOn: '2026-12-01',
      },
    ],
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderContacts>);
  workView.mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'work-new',
              at: '2026-12-25T01:00:00.000Z',
              actorId: null,
              type: 'address',
              done: true,
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);

  render(<CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />);

  const rows = screen
    .getByRole('list', { name: '이 주문의 기록 목록' })
    .querySelectorAll('li');
  expect(rows[0].textContent).not.toContain('다시 연락');
  expect(rows[1].textContent).toContain('다시 연락');
});

it('연락 읽기 권한이 없으면 본문 조회를 하지 않고 필요한 권한을 보인다', () => {
  can.mockImplementation(
    (permissions) =>
      ({
        status: 'ready',
        allowed:
          permissions[0] === 'cs.inquiry.read' && permissions.length === 1,
      }) as ReturnType<typeof useCan>
  );

  render(<CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />);

  expect(contacts).toHaveBeenCalledWith('order-a', false);
  expect(screen.getByText(/연락 본문을 보려면/)).toBeTruthy();
  expect(
    screen.getByRole('list', { name: '이 주문의 기록 목록' })
  ).toBeTruthy();
});
