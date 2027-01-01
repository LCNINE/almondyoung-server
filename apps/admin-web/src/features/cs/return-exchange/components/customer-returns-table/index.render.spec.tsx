/**
 * @jest-environment jsdom
 */
import { useSyncExternalStore, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import {
  act,
  cleanup,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { customerReturnQueryKeys } from '@/lib/services/customer-returns/query-keys';
import type {
  CustomerReturnListItem,
  CustomerReturnListQuery,
} from '@/lib/types/dto/customer-returns';
import ReturnExchangeTemplate from '../../template';

const mockList = jest.fn<Promise<unknown>, [CustomerReturnListQuery]>();
let mockSearch = '';
let mockAllowed = true;
const mockListeners = new Set<() => void>();

jest.mock('next/navigation', () => ({
  usePathname: () => '/cs/return-exchange',
  useRouter: () => ({
    replace: (url: string) => {
      mockSearch = url.split('?')[1] ?? '';
      mockListeners.forEach((listener) => listener());
    },
  }),
  useSearchParams: () =>
    new URLSearchParams(
      useSyncExternalStore(
        (listener) => {
          mockListeners.add(listener);

          return () => mockListeners.delete(listener);
        },
        () => mockSearch
      )
    ),
}));
jest.mock('@/lib/api/domains/customer-returns', () => ({
  customerReturnApi: {
    list: (query: CustomerReturnListQuery) => mockList(query),
  },
}));
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: ReactNode }) =>
    mockAllowed ? children : null,
}));
jest.mock('../customer-return-sheet', () => ({
  CustomerReturnSheet: ({ id }: { id: string | null }) =>
    id && <div data-testid="sheet">{id}</div>,
}));
jest.mock('../receive-dialog', () => ({
  ReceiveDialog: ({
    targets,
    onReceived,
    onClose,
  }: {
    targets: Array<{ id: string }>;
    onReceived: (id: string) => void;
    onClose: () => void;
  }) => (
    <div>
      <div data-testid="receive">{targets.map(({ id }) => id).join(',')}</div>
      <button type="button" onClick={() => onReceived('2')}>
        2번 받음
      </button>
      <button type="button" onClick={onClose}>
        창 닫기
      </button>
    </div>
  ),
}));

const row = (
  id: string,
  change: Partial<CustomerReturnListItem> = {}
): CustomerReturnListItem => ({
  id,
  salesOrderId: `so-${id}`,
  orderNo: `주문-${id}`,
  channelOrderId: `ch-${id}`,
  customerName: '김*정',
  status: 'expected',
  kind: 'return',
  reason: 'change_of_mind',
  feeBearer: 'customer',
  requestedBy: 'customer',
  requestedAt: '2026-12-26T00:00:00.000Z',
  arrivedAt: null,
  refundDueAt: null,
  settledAt: null,
  cancelledAt: null,
  quantity: 3,
  expectedQty: 3,
  arrivedQty: 0,
  lines: [{ productName: `상품-${id}`, quantity: 3 }],
  productSummary: `상품-${id}`,
  refundAmount: null,
  pickupWaybillNo: '538000127221',
  attention: [],
  ...change,
});

const ROWS = [
  row('1'),
  row('2', {
    status: 'arrived',
    expectedQty: 4,
    arrivedQty: 1,
    arrivedAt: '2026-12-20T00:00:00.000Z',
    refundDueAt: '2026-12-23T14:59:59.999Z',
    attention: ['partial_arrival', 'refund_overdue'],
  }),
  row('3', { status: 'settled', expectedQty: 5, arrivedQty: 5 }),
];

const page = (items: CustomerReturnListItem[], total = items.length) => ({
  items,
  total,
  attentionCount: 2,
});

beforeEach(() => {
  mockSearch = '';
  mockAllowed = true;
  mockList.mockReset();
  mockList.mockResolvedValue(page(ROWS));
  jest.useFakeTimers({
    now: new Date('2026-12-28T16:00:00.000Z'),
    doNotFake: ['setTimeout', 'setInterval', 'setImmediate', 'queueMicrotask'],
  });
});

afterEach(() => {
  cleanup();
  jest.useRealTimers();
});

async function open() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <ReturnExchangeTemplate />
    </QueryClientProvider>
  );
  await screen.findByText('상품-1');

  return { client, user: userEvent.setup() };
}

const rowOf = (id: string) => {
  const found = screen.getByText(`상품-${id}`).closest('tr');

  if (!found) throw new Error(`row ${id}`);

  return within(found);
};

const pick = (id: string) =>
  screen.getByRole<HTMLInputElement>('checkbox', { name: `주문-${id} 선택` });

it('처음엔 입고할 것을 세 달 전 한국 날짜부터 부른다', async () => {
  await open();

  expect(mockList).toHaveBeenCalledTimes(1);
  expect(mockList).toHaveBeenCalledWith({
    bucket: 'receiving',
    requestedFrom: '2026-09-29',
    limit: 20,
    offset: 0,
  });
});

it('검색을 눌러야 조건이 주소와 요청에 적용된다', async () => {
  const { user } = await open();

  await user.click(screen.getByRole('radio', { name: '전체' }));
  await user.selectOptions(
    screen.getByRole('combobox', { name: '종류' }),
    '교환'
  );
  await user.selectOptions(
    screen.getByRole('combobox', { name: '상태' }),
    '확인 필요(2)'
  );
  await user.type(screen.getByRole('textbox', { name: '검색어' }), ' 김 ');
  expect(mockList).toHaveBeenCalledTimes(1);

  await user.click(screen.getByRole('button', { name: '검색' }));
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));
  expect(mockList).toHaveBeenLastCalledWith({
    bucket: 'attention',
    kind: 'exchange',
    q: '김',
    limit: 20,
    offset: 0,
  });
  expect(Object.fromEntries(new URLSearchParams(mockSearch))).toEqual({
    bucket: 'attention',
    kind: 'exchange',
    period: 'all',
    q: '김',
  });
});

it('체크한 두 건을 한 창에서 연다', async () => {
  const { user } = await open();

  expect(pick('3').disabled).toBe(true);
  await user.click(screen.getByRole('checkbox', { name: '모두 선택' }));
  await user.click(screen.getByRole('button', { name: '선택 입고처리 2건' }));

  expect(screen.getByTestId('receive').textContent).toBe('1,2');
  expect(screen.queryByTestId('sheet')).toBeNull();
});

it('줄을 누르면 상세가, 입고처리를 누르면 창만 열린다', async () => {
  const { user } = await open();

  await user.click(rowOf('1').getByRole('button', { name: '입고처리' }));
  expect(screen.getByTestId('receive').textContent).toBe('1');
  expect(screen.queryByTestId('sheet')).toBeNull();
  expect(rowOf('3').queryByRole('button', { name: '입고처리' })).toBeNull();

  await user.click(screen.getByText('상품-3'));
  expect(screen.getByTestId('sheet').textContent).toBe('3');
});

it('덜 도착과 남은 수량, 확인 필요와 기한을 보인다', async () => {
  await open();

  expect(rowOf('1').getByText('도착 대기')).toBeTruthy();
  expect(rowOf('2').getAllByText('덜 도착')).toHaveLength(1);
  expect(rowOf('2').getByText('환불 기한 지남')).toBeTruthy();
  expect(rowOf('2').getByText('기한 2026-12-23')).toBeTruthy();
  expect(rowOf('2').getByRole('cell', { name: '3' })).toBeTruthy();
  expect(rowOf('3').getByRole('cell', { name: '5' })).toBeTruthy();
});

it('환불을 자동으로 다시 시도하는 동안과 멈춘 뒤를 다르게 보인다', async () => {
  mockList.mockResolvedValue(
    page([
      row('1', { status: 'refund_pending' }),
      row('2', { status: 'refund_pending', attention: ['settlement_failed'] }),
    ])
  );
  await open();

  expect(rowOf('1').getByText('환불 다시 시도 중')).toBeTruthy();
  expect(rowOf('2').getByText('환불 실패')).toBeTruthy();
  expect(rowOf('2').getByText('정산 실패')).toBeTruthy();
});

it('사라졌다 돌아온 줄은 선택이 풀려 있다', async () => {
  const { client, user } = await open();
  const refresh = () =>
    act(() =>
      client.invalidateQueries({ queryKey: customerReturnQueryKeys.all })
    );

  await user.click(pick('1'));
  await user.click(pick('2'));
  mockList.mockResolvedValue(page([ROWS[1]]));
  await refresh();
  expect(
    await screen.findByRole('button', { name: '선택 입고처리 1건' })
  ).toBeTruthy();

  mockList.mockResolvedValue(page(ROWS));
  await refresh();
  await screen.findByText('상품-1');
  expect(pick('1').checked).toBe(false);
  expect(pick('2').checked).toBe(true);
});

it('쪽을 넘기면 다음 묶음을 부르고, 그 쪽이 없어지면 마지막 쪽으로 간다', async () => {
  mockList.mockResolvedValue(page(ROWS, 21));
  const { user } = await open();

  mockList.mockImplementation(({ offset }) =>
    Promise.resolve(offset ? page([], 20) : page(ROWS, 20))
  );
  await user.click(screen.getByRole('button', { name: '다음' }));

  await waitFor(() =>
    expect(mockList).toHaveBeenCalledWith(
      expect.objectContaining({ offset: 20 })
    )
  );
  expect(await screen.findByText('1 / 2')).toBeTruthy();
  expect(screen.getByText('상품-1')).toBeTruthy();
});

it('입고 권한이 없으면 선택과 입고처리 버튼이 없다', async () => {
  mockAllowed = false;
  await open();

  expect(screen.queryByRole('checkbox')).toBeNull();
  expect(screen.queryByRole('button', { name: /입고처리/ })).toBeNull();
});

it('받은 반품은 목록에 남아 있어도 선택이 풀린다', async () => {
  const { client, user } = await open();

  await user.click(screen.getByRole('checkbox', { name: '모두 선택' }));
  await user.click(screen.getByRole('button', { name: '선택 입고처리 2건' }));
  await user.click(screen.getByRole('button', { name: '2번 받음' }));
  mockList.mockResolvedValue(
    page([ROWS[0], { ...ROWS[1], arrivedQty: 2 }, ROWS[2]])
  );
  await act(() =>
    client.invalidateQueries({ queryKey: customerReturnQueryKeys.lists })
  );
  await user.click(screen.getByRole('button', { name: '창 닫기' }));

  expect(await rowOf('2').findByRole('cell', { name: '2' })).toBeTruthy();
  expect(pick('2').checked).toBe(false);
  expect(pick('1').checked).toBe(true);
  expect(
    screen.getByRole('button', { name: '선택 입고처리 1건' })
  ).toBeTruthy();
});

it('새 조건을 읽는 동안 앞 목록의 줄은 고르거나 받을 수 없다', async () => {
  const { user } = await open();
  let answer: (value: unknown) => void = () => undefined;
  mockList.mockReturnValue(
    new Promise((resolve) => {
      answer = resolve;
    })
  );

  await user.selectOptions(
    screen.getByRole('combobox', { name: '종류' }),
    '반품'
  );
  await user.click(screen.getByRole('button', { name: '검색' }));
  await waitFor(() => expect(mockList).toHaveBeenCalledTimes(2));

  const receive = () =>
    rowOf('1').getByRole<HTMLButtonElement>('button', { name: '입고처리' });
  const all = () =>
    screen.getByRole<HTMLInputElement>('checkbox', { name: '모두 선택' });
  expect(pick('1').disabled).toBe(true);
  expect(all().disabled).toBe(true);
  expect(receive().disabled).toBe(true);

  await act(async () => answer(page(ROWS)));
  await waitFor(() => expect(pick('1').disabled).toBe(false));
  expect(all().disabled).toBe(false);
  expect(receive().disabled).toBe(false);
});

it('미도착으로 닫은 반품은 접수 수량을 보인다', async () => {
  mockList.mockResolvedValue(
    page([row('1', { status: 'arrived', expectedQty: 4, arrivedQty: 1 })])
  );
  await open();

  expect(rowOf('1').getByRole('cell', { name: '4' })).toBeTruthy();
});
