/** @jest-environment jsdom */
import { useState } from 'react';
import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const list = jest.fn();
jest.mock('@/lib/services/orders/queries', () => ({
  useOrderProgressOrders: (p: unknown) => list(p),
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => () => '',
}));
jest.mock('@/features/order/carrier-tracking/carrier-attention-panel', () => ({
  CarrierAttentionPanel: () => null,
}));
jest.mock('./pending-transfers', () => ({ PendingTransfers: () => null }));
jest.mock('./shortage-split-action', () => ({
  ShortageSplitAction: () => <button type="button">나눠 보내기</button>,
}));
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: jest.fn() }) }));
jest.mock('@/hooks/use-permission', () => ({
  useCanOpen: () => 'allowed',
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/features/order/cancel-settlement/manual-refund-todo', () => ({
  ManualRefundTodo: () => null,
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useChangeAllocationTier: jest.fn(),
  useRetryCancelSettlement: () => ({ mutate: jest.fn(), isPending: false }),
  useManualRefundCancelSettlement: () => ({ mutate: jest.fn(), isPending: false }),
  useRecheckAllWalletRefunds: () => ({ mutate: jest.fn(), reset: jest.fn(), isPending: false, isSuccess: false, isError: false }),
  useRecheckWalletRefund: () => ({ mutate: jest.fn(), reset: jest.fn(), isPending: false, isSuccess: false, isError: false }),
}));
let mockCanRun = true;
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) =>
    mockCanRun ? children : null,
}));
jest.mock('@/features/order/allocation-tier/allocation-tier-dialog', () => ({
  AllocationTierDialog: ({
    target,
  }: {
    target: {
      fulfillmentOrderId: string;
      orderText: string | null;
      tier: string;
    } | null;
  }) =>
    target && (
      <div role="dialog">{`${target.orderText} ${target.fulfillmentOrderId} ${target.tier} 순위 창`}</div>
    ),
}));
jest.mock('../cs/cs-detail', () => ({
  CsDetail: (p: {
    item: { orderNo: string };
    inList: boolean;
    onClose: () => void;
  }) => (
    <div role="region" aria-label="CS 상세">
      {p.item.orderNo} {p.inList ? '목록에 있음' : '목록에 없음'}
      <button onClick={p.onClose}>닫기</button>
    </div>
  ),
}));

import { emptyCsDraft, type CsDrafts } from '../cs/cs-drafts';
import { StageOrders } from './stage-orders';
import { DEFAULT_BOARD_FILTERS, type BoardFilters } from '../board-url';
import {
  stateLabel,
  type StageSummary,
} from '@/lib/api/domains/orders/order-progress.shape';

const item = (id: string) => ({
  salesOrderId: id,
  orderNo: `no-${id}`,
  displayOrderNo: `no-${id}`,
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
  cs: {
    customerPhone: '010-1111-2222',
    recipientName: null,
    recipientPhone: null,
    totalAmount: 12000,
    firstItemName: '가위',
    firstItemQty: 1,
    itemCount: 3,
    hasMemo: true,
    lastContact: null,
  },
});
const answer = (ids: string[], more: object = {}) =>
  list.mockReturnValue({
    data: { pages: [{ items: ids.map(item) }] },
    refetch: jest.fn(),
    ...more,
  });
const answerItems = (items: object[]) =>
  list.mockReturnValue({ data: { pages: [{ items }] }, refetch: jest.fn() });

const NOW = new Date('2026-11-24T01:00:00Z');
function Host({
  stage = 'fo',
  summary,
}: {
  stage?: 'fo' | 'reserve' | 'cancel_request';
  summary?: StageSummary;
}) {
  const [drafts, setDrafts] = useState<CsDrafts>({});
  const [filters, setFilters] = useState<BoardFilters>(DEFAULT_BOARD_FILTERS);
  return (
    <StageOrders
      filters={filters}
      onFilters={(change) => setFilters((all) => ({ ...all, ...change }))}
      stage={stage}
      summary={summary}
      now={NOW}
      drafts={drafts}
      setDraft={(id, change) =>
        setDrafts((a) => ({ ...a, [id]: change(a[id] ?? emptyCsDraft()) }))
      }
    />
  );
}

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

beforeEach(() => {
  mockCanRun = true;
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'id',
  });
});

it('줄에서 연락처·상품·금액·메모를 바로 본다', () => {
  answer(['a']);
  render(<Host />);
  const row = screen.getAllByRole('row')[1];
  expect(
    within(row).getByRole('button', {
      name: '주문자 연락처 010-1111-2222 복사',
    })
  ).toBeTruthy();
  expect(within(row).getByText('가위 1개 외 2종')).toBeTruthy();
  expect(within(row).getByText('12,000원')).toBeTruthy();
  expect(within(row).getByText('메모 있음')).toBeTruthy();
});

it('펼친 주문이 목록에서 빠져도 상세가 닫히지 않고, 없어졌다고 알린다', () => {
  answer(['a', 'b']);
  const view = render(<Host />);
  fireEvent.click(screen.getByRole('button', { name: /no-a/ }));
  expect(screen.getByRole('region', { name: 'CS 상세' }).textContent).toContain(
    'no-a 목록에 있음'
  );
  answer(['b']);
  view.rerender(<Host />);
  expect(screen.getByRole('region', { name: 'CS 상세' }).textContent).toContain(
    'no-a 목록에 없음'
  );
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(screen.queryByRole('region', { name: 'CS 상세' })).toBeNull();
});

it('고객 이름이나 줄의 빈 곳을 누르면 그 주문의 상세가 열린다', () => {
  answer(['a']);
  render(<Host />);
  const name = screen.getByRole('button', { name: '김하나' });
  expect(name.getAttribute('aria-expanded')).toBe('false');
  fireEvent.click(name);
  expect(name.getAttribute('aria-expanded')).toBe('true');
  expect(screen.getByRole('region', { name: 'CS 상세' }).textContent).toContain(
    'no-a'
  );
  expect(
    screen.getByRole('button', { name: /no-a/ }).getAttribute('aria-expanded')
  ).toBe('true');

  fireEvent.click(screen.getByText('가위 1개 외 2종'));
  expect(screen.queryByRole('region', { name: 'CS 상세' })).toBeNull();
});

it('고른 세부 상태가 요약에서 사라지면 전체로 돌아간다', () => {
  const summaryOf = (states: string[]): StageSummary => ({
    stage: 'fo',
    open: states.length,
    stuck: 0,
    oldestEnteredAt: null,
    states: states.map((state) => ({ state, open: 1, stuck: 0 })),
  });
  answer(['a']);
  const view = render(<Host summary={summaryOf(['created', 'shipped'])} />);
  fireEvent.click(
    screen.getByRole('button', { name: new RegExp(stateLabel('created')) })
  );
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ state: 'created' })
  );

  view.rerender(<Host summary={summaryOf(['shipped'])} />);
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ state: '' }));
  expect(screen.getByText('총')).toBeTruthy();

  view.rerender(<Host summary={summaryOf(['created', 'shipped'])} />);
  expect(list).toHaveBeenLastCalledWith(expect.objectContaining({ state: '' }));
});

it('«오늘 연락할 주문»은 서버가 거른다', () => {
  answer(['a']);
  render(<Host />);
  fireEvent.click(screen.getByRole('checkbox', { name: '오늘 연락할 주문' }));
  expect(list).toHaveBeenLastCalledWith(
    expect.objectContaining({ followUpDue: true })
  );
});

it('못 읽은 목록은 «없음»이 아니라 못 읽었다고 한다', () => {
  answer([], { isError: true });
  render(<Host />);
  expect(screen.getByRole('alert').textContent).toContain(
    '목록을 불러오지 못했습니다'
  );
  expect(screen.queryByText('이 단계에 머무는 주문 없음')).toBeNull();
});

it('연락처를 싣지 않은 응답은 빈 칸이 아니라 못 불러왔다고 한다', () => {
  list.mockReturnValue({
    data: { pages: [{ items: [{ ...item('a'), cs: null }] }] },
  });
  render(<Host />);
  for (const text of [
    '연락처를 불러오지 못했습니다',
    '상품을 불러오지 못했습니다',
    '연락 기록을 불러오지 못했습니다',
  ])
    expect(screen.getByText(text)).toBeTruthy();
});

it('조치 칸은 표가 가로로 밀려도 오른쪽에 남고, 긴 안내는 칸 안에서 줄을 바꾼다', () => {
  answerItems([{ ...item('a'), fulfillmentOrderId: 'fo-a' }]);
  render(<Host stage="reserve" />);

  const head = screen.getByRole('columnheader', { name: '조치' });
  const cell = screen
    .getByRole('button', { name: /순위 바꾸기/ })
    .closest('td')!;
  for (const el of [head, cell]) {
    expect(el.classList.contains('sticky')).toBe(true);
    expect(el.classList.contains('right-0')).toBe(true);
  }
  expect(cell.classList.contains('whitespace-nowrap')).toBe(false);
});

it('취소 요청 줄의 조치 단추는 칸을 넘지 않게 세로로 쌓고, 칸은 오른쪽에 남는다', () => {
  answerItems([
    {
      ...item('a'),
      settlement: {
        requestId: 'r1',
        phase: 'refused',
        mode: 'auto',
        confirmedAt: '2026-11-24T00:00:00Z',
        deadlineAt: '2026-11-27T00:00:00Z',
        lastFailure: null,
        marketRequest: false,
      },
    },
  ]);
  const { container } = render(<Host stage="cancel_request" />);

  const retry = screen.getByRole('button', { name: '다시 시도' });
  const manual = screen.getByRole('button', { name: '계좌 송금으로 환불' });
  expect(retry.parentElement).toBe(manual.parentElement);
  expect(retry.parentElement!.classList.contains('flex-col')).toBe(true);
  expect(retry.closest('td')!.classList.contains('sticky')).toBe(true);
  expect(container.querySelector<HTMLElement>('col:last-child')!.style.width).toBe('130px');
});

it('자동 처리가 멈춘 줄은 무엇이 안 끝났는지와 다음 할 일을 글로 보인다', () => {
  const gaveUp = [
    {
      rule: 'resume-pending-consolidation',
      row: 25,
      since: '2026-11-23T00:00:00.000Z',
      lastError: null,
    },
  ];
  answerItems([{ ...item('a'), gaveUp }, item('b')]);
  render(<Host />);

  const [a, b] = screen.getAllByRole('row').slice(1);
  expect(a.textContent).toContain('자동 멈춤 · 상자가 안 합쳐짐');
  expect(within(a).getByText('개발팀에 주문번호를 알려 주세요')).toBeTruthy();
  expect(a.textContent).not.toContain('#25');
  expect(b.textContent).not.toContain('자동 멈춤');
});

it('세부 상태 칸은 멈춘 줄이 있을 때만 넓어진다', () => {
  const stateCol = (el: HTMLElement) => el.querySelectorAll('col')[5].style.width;
  answerItems([item('a')]);
  const plain = render(<Host />);
  expect(stateCol(plain.container)).toBe('90px');
  plain.unmount();

  const gaveUp = [
    { rule: 'retry-channel-settlement', row: 36, since: '2026-11-23T00:00:00.000Z', lastError: null },
  ];
  answerItems([item('a'), { ...item('b'), gaveUp }]);
  expect(stateCol(render(<Host />).container)).toBe('190px');
});

describe('배정 순위', () => {
  const tierMenus = () =>
    screen.queryAllByRole('button', { name: /순위 바꾸기/ });

  it('예약 단계 줄은 출고주문이 있을 때만 순위 메뉴를 두고, 고른 순위로 창을 연다', async () => {
    answerItems([
      { ...item('a'), fulfillmentOrderId: 'fo-a', allocationTier: 'normal' },
      item('b'),
    ]);
    render(<Host stage="reserve" />);

    expect(tierMenus()).toHaveLength(1);
    await userEvent.click(tierMenus()[0]);
    await userEvent.click(
      screen.getByRole('menuitemradio', { name: '배정 보류' })
    );
    expect(screen.getByRole('dialog').textContent).toBe('no-a fo-a hold 순위 창');
  });

  it('다른 단계 줄과 권한 없는 사람에게는 메뉴가 없다', () => {
    answerItems([{ ...item('a'), fulfillmentOrderId: 'fo-a' }]);
    const view = render(<Host />);
    expect(tierMenus()).toEqual([]);

    mockCanRun = false;
    view.rerender(<Host stage="reserve" />);
    expect(tierMenus()).toEqual([]);
  });

  it('예약 단계의 보류 주문은 모자란 상품 대신 «재고를 잡지 않는다» 고 하고 나눠 보내기를 숨긴다', () => {
    const shortage = {
      shipmentId: 'box-1',
      manifestVersion: 1,
      consolidated: false,
      splittable: true,
      skuKinds: 1,
      shortSkuKinds: 1,
      items: [{ skuId: 'k1', skuName: '가위', shortQty: 2, expectedArrival: null }],
    };
    answerItems([
      { ...item('a'), fulfillmentOrderId: 'fo-a', allocationTier: 'hold', shortage },
      { ...item('b'), fulfillmentOrderId: 'fo-b', allocationTier: 'normal', shortage },
    ]);
    render(<Host stage="reserve" />);

    const [held, normal] = screen.getAllByRole('row').slice(1);
    expect(
      within(held).getByText('배정 보류 — 재고를 잡지 않습니다')
    ).toBeTruthy();
    expect(within(held).queryByRole('list', { name: '모자란 상품' })).toBeNull();
    expect(within(held).queryByRole('button', { name: '나눠 보내기' })).toBeNull();
    // 보류를 풀 수 있게 순위 메뉴는 남는다
    expect(within(held).getByRole('button', { name: /순위 바꾸기/ })).toBeTruthy();
    expect(within(normal).getByRole('list', { name: '모자란 상품' })).toBeTruthy();
    expect(within(normal).getByRole('button', { name: '나눠 보내기' })).toBeTruthy();
  });

  it('보류한 주문은 세부 상태에 «배정 보류» 배지가 보이고 보통인 주문에는 없다', () => {
    answerItems([
      { ...item('a'), allocationTier: 'hold' },
      { ...item('b'), allocationTier: 'normal' },
    ]);
    render(<Host />);

    const [a, b] = screen.getAllByRole('row').slice(1);
    expect(within(a).getByText('배정 보류')).toBeTruthy();
    expect(within(b).queryByText('보통')).toBeNull();
  });
});
