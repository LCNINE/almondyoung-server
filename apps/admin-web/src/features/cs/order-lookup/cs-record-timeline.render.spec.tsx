/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { useCan } from '@/hooks/use-permission';
import { useOrderContacts } from '@/lib/services/orders/order-cs';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { CsRecordTimeline } from './cs-record-timeline';

jest.mock('@/hooks/use-permission', () => ({ useCan: jest.fn() }));
jest.mock('@/lib/services/orders/order-cs', () => ({
  useOrderContacts: jest.fn(),
}));
jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: jest.fn(),
}));
jest.mock('./linked-cs-case-panel', () => ({
  LinkedCsCasePanel: ({ requestedCaseId }: { requestedCaseId: string }) => (
    <div aria-label="연결된 CS 건">{requestedCaseId}</div>
  ),
}));

const contacts = jest.mocked(useOrderContacts);
const workView = jest.mocked(useOrderWorkView);
const can = jest.mocked(useCan);
const operatorNames = jest.mocked(useOperatorNames);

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
  operatorNames.mockReset();
  operatorNames.mockReturnValue((id: string | null | undefined) =>
    id === 'operator-a' ? '담당자 가' : id === 'operator-b' ? '담당자 나' : ''
  );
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
  expect(
    screen
      .getByRole('button', { name: '이 CS 건 열기' })
      .getAttribute('aria-pressed')
  ).toBe('true');
});

it('연락과 처리 기록의 담당자 이름을 보이고 목록을 키보드로 스크롤할 수 있다', () => {
  workView.mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'work-a',
              at: '2026-12-24T02:00:00.000Z',
              actorId: 'operator-b',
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

  const list = screen.getByRole('list', { name: '이 주문의 기록 목록' });
  expect(list.textContent).toContain('담당자 가');
  expect(list.textContent).toContain('담당자 나');
  expect(list.tabIndex).toBe(0);
});

it('긴 현재 메모를 기록 스크롤 밖에 고정한다', () => {
  render(
    <CsRecordTimeline
      orderId="order-a"
      memo={'메모'.repeat(500)}
      timeline={[]}
    />
  );

  const memo = screen.getByText('현재 주문 메모 · 시각 없음');
  expect(memo.closest('ol')).toBeNull();
  expect(
    screen.getByRole('list', { name: '이 주문의 기록 목록' })
  ).toBeTruthy();
});

it('권한 확인 실패를 끝나지 않는 로딩 대신 복구 안내로 보인다', () => {
  can.mockReturnValue({ status: 'error' } as ReturnType<typeof useCan>);

  render(<CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />);

  expect(screen.getByText(/권한을 확인하지 못했습니다/)).toBeTruthy();
  expect(screen.queryByText('아직 불러오는 기록이 있습니다.')).toBeNull();
  expect(screen.queryByText('기록이 없습니다.')).toBeNull();
});

it('처리 기록 조회 실패와 주문 응답 누락을 빈 기록과 구별한다', () => {
  workView.mockReturnValue({
    works: new Map(),
    ready: false,
    failed: true,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
  const view = render(
    <CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />
  );

  expect(screen.getByRole('alert').textContent).toContain(
    '일부 기록을 읽지 못했습니다'
  );
  expect(
    screen.getByRole('button', { name: '처리 기록 다시 읽기' })
  ).toBeTruthy();
  expect(screen.queryByText('기록이 없습니다.')).toBeNull();

  workView.mockReturnValue({
    works: new Map(),
    ready: true,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
  view.rerender(
    <CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />
  );

  expect(screen.getByText('처리 기록 응답에 이 주문이 없습니다.')).toBeTruthy();
});

it('주문을 바꾸는 동안 이전 주문의 처리 기록을 보이지 않는다', () => {
  const view = render(
    <CsRecordTimeline orderId="order-a" memo={null} timeline={[]} />
  );

  workView.mockReturnValue({
    works: new Map([
      ['order-a', { csRecords: [{ key: 'old', type: 'address' }] }],
    ]),
    ready: false,
    failed: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderWorkView>);
  contacts.mockReturnValue({
    data: undefined,
    isError: false,
    refetch: jest.fn(),
  } as unknown as ReturnType<typeof useOrderContacts>);
  view.rerender(
    <CsRecordTimeline orderId="order-b" memo={null} timeline={[]} />
  );

  expect(workView).toHaveBeenLastCalledWith(['order-b']);
  expect(
    screen.queryByRole('list', { name: '이 주문의 기록 목록' })
  ).toBeNull();
  expect(screen.getByText('아직 불러오는 기록이 있습니다.')).toBeTruthy();
});

it('처리 기록의 자유 글·식별자는 숨기고 정해진 더 보내기 사유만 보인다', () => {
  workView.mockReturnValue({
    works: new Map([
      [
        'order-a',
        {
          csRecords: [
            {
              key: 'extra-send:amendment-a:line-a',
              type: 'order_edit',
              done: true,
              at: '2026-12-24T01:00:00.000Z',
              actorId: 'operator-b',
              note: '누락 재발송 1개',
              payload: 'HIDDEN_PAYLOAD',
            },
            {
              key: 'INTERNAL_RECORD_KEY',
              type: 'waybill_change',
              done: false,
              at: '2026-12-24T02:00:00.000Z',
              actorId: 'HIDDEN_ACTOR_ID',
              note: 'HIDDEN_FREE_TEXT',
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

  expect(screen.getByText('누락 재발송 1개')).toBeTruthy();
  expect(screen.getByText('송장변경')).toBeTruthy();
  expect(document.body.textContent).not.toMatch(
    /INTERNAL_RECORD_KEY|HIDDEN_PAYLOAD|HIDDEN_FREE_TEXT|HIDDEN_ACTOR_ID/
  );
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
  expect(
    screen.getByText(/필요한 권한: 문의 조회 또는 출고 현황 조회/)
  ).toBeTruthy();
  expect(
    screen.getByRole('list', { name: '이 주문의 기록 목록' })
  ).toBeTruthy();
});
