/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type {
  ConsolidationBoardGroup,
  ConsolidationBoardShipment,
  ShipmentConsolidationResponse,
} from '@/lib/types/dto/fulfillment';
import type { PendingCommand } from '@/features/order/fulfillments/detail/consolidation-sheet-model';
import { kstDateKey } from '../board-model';
import ConsolidationTemplate from './index';

const mockMutateAsync = jest.fn<
  Promise<ShipmentConsolidationResponse>,
  [PendingCommand]
>();
const mockRefetch = jest.fn<Promise<unknown>, []>();
const mockInvalidate = jest.fn<Promise<void>, [unknown]>();
let mockGroups: ConsolidationBoardGroup[] = [];
let mockBoardState = { isFetching: false, isPaused: false, isError: false };
let mockPermissions: { loading: boolean; denied: string[] } = {
  loading: false,
  denied: [],
};

let mockParams = new URLSearchParams();
const mockBoardWarehouse = jest.fn<void, [string]>();
const mockHistory = jest.fn<null, [{ initialDate: string }]>(() => null);

jest.mock('next/navigation', () => ({
  useSearchParams: () => mockParams,
}));

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () => ({ invalidateQueries: mockInvalidate }),
}));

jest.mock('@/lib/services/inventory/queries', () => ({
  useWarehouses: () => ({
    data: [
      { id: 'wh-1', name: '부천' },
      { id: 'wh-2', name: '중국' },
    ],
  }),
}));

jest.mock('@/lib/services/orders', () => ({
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
  useConsolidationBoard: (warehouseId: string) => (
    mockBoardWarehouse(warehouseId),
    {
      data: { groups: mockGroups },
      isLoading: false,
      isFetching: mockBoardState.isFetching,
      isPaused: mockBoardState.isPaused,
      isError: mockBoardState.isError,
      error: null,
      refetch: mockRefetch,
    }
  ),
  useCreateShipmentConsolidation: () => ({
    mutateAsync: mockMutateAsync,
    isPending: false,
  }),
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    can: (anyOf: readonly string[]) =>
      anyOf.some((key) => !mockPermissions.denied.includes(key)),
    canRun: () => true,
    isPermissionLoading: mockPermissions.loading,
  }),
}));

const mockSheet = jest.fn<null, [Record<string, unknown>]>(() => null);

jest.mock('@/features/order/fulfillments/detail/consolidation-sheet', () => ({
  ConsolidationSheet: (props: Record<string, unknown>) => mockSheet(props),
}));

jest.mock('./history-section', () => ({
  HistorySection: (props: { initialDate: string }) => mockHistory(props),
}));

// 멱등키를 만드는 crypto.randomUUID 가 jest 의 jsdom(20) 에는 없다.
Object.defineProperty(globalThis.crypto, 'randomUUID', {
  value: randomUUID,
  configurable: true,
});

const today = new Date();
const yesterday = new Date(today.getTime() - 86_400_000);

const box = (
  shipmentId: string,
  orderedAt: Date,
  overrides: Partial<ConsolidationBoardShipment> = {}
): ConsolidationBoardShipment => ({
  shipmentId,
  status: 'draft',
  salesOrderNos: [shipmentId.toUpperCase()],
  itemSummary: '상품',
  totalQty: 1,
  items: [{ skuId: `sku-${shipmentId}`, name: '립밤', qty: 1 }],
  batchId: null,
  waybillTrackingNo: null,
  manifestVersion: 1,
  reservationVersion: 1,
  createdAt: orderedAt.toISOString(),
  orderedAt: orderedAt.toISOString(),
  salesChannels: ['medusa'],
  split: null,
  ...overrides,
});

const groupOf = (
  key: string,
  orderedAt: Date,
  memoDiffers = false
): ConsolidationBoardGroup => ({
  key,
  recipientSnapshot: { recipientName: `고객${key}`, roadAddress: '서울시 1' },
  memoDiffers,
  canMergeNow: true,
  shipments: [box(`${key}a`, orderedAt), box(`${key}b`, orderedAt)],
});

const todayGroup = (key: string) => groupOf(key, today);
const yesterdayGroup = (key: string) => groupOf(key, yesterday);
const memoGroup = (key: string) => groupOf(key, today, true);

const completedResponse = (): ShipmentConsolidationResponse => ({
  operationId: 'op-1',
  operationStatus: 'completed',
  sourceShipmentIds: [],
  targetShipmentId: 't-1',
});

const networkError = () => new Error('Network Error');

const conflictError = () =>
  Object.assign(new Error('reject'), {
    response: { status: 409, data: {} },
  });

const mergeButton = () => screen.getByRole('button', { name: '묶음발송정리' });

beforeEach(() => {
  jest.clearAllMocks();
  mockRefetch.mockResolvedValue({ isError: false });
  mockInvalidate.mockResolvedValue(undefined);
  mockMutateAsync.mockResolvedValue(completedResponse());
  mockGroups = [];
  mockBoardState = { isFetching: false, isPaused: false, isError: false };
  mockPermissions = { loading: false, denied: [] };
});

describe('묶음발송정리', () => {
  it('고른 날짜의 묶을 수 있는 묶음을 전부 차례로 묶고 진행을 보여 준다', async () => {
    mockGroups = [
      todayGroup('g1'),
      todayGroup('g2'),
      memoGroup('g3'),
      yesterdayGroup('g4'),
    ];
    render(<ConsolidationTemplate />);

    expect(
      screen.getByText(/묶음 2개를 묶습니다 · 직접 확인 1묶음은 제외/)
    ).toBeTruthy();

    await userEvent.click(mergeButton());

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(2));
    expect(
      mockMutateAsync.mock.calls.map((call) =>
        call[0].data.sources.map((source) => source.shipmentId)
      )
    ).toEqual([
      ['g1a', 'g1b'],
      ['g2a', 'g2b'],
    ]);
    expect(await screen.findByText('묶음정리 완료')).toBeTruthy();
    expect(screen.getByRole('progressbar').getAttribute('aria-valuenow')).toBe(
      '2'
    );
    expect(screen.getByText('2묶음을 모두 묶었습니다.')).toBeTruthy();
    expect(mockRefetch).toHaveBeenCalled();
    expect(mockInvalidate).toHaveBeenCalledWith({
      queryKey: ['sales-orders'],
    });
  });

  it('실행 중엔 다시 누를 수 없고 나가기 경고를 건다', async () => {
    let release: () => void = () => undefined;

    mockMutateAsync.mockImplementationOnce(
      () =>
        new Promise((ok) => {
          release = () => ok(completedResponse());
        })
    );
    mockGroups = [todayGroup('g1')];
    const add = jest.spyOn(window, 'addEventListener');
    const remove = jest.spyOn(window, 'removeEventListener');

    render(<ConsolidationTemplate />);
    await userEvent.click(mergeButton());

    // 진행 창이 떠 있는 동안 뒤 화면은 보조기기에서 가려진다
    expect(
      screen
        .getByRole('button', { name: '묶음발송정리', hidden: true })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(screen.getByText('묶음정리 중')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '확인' })).toBeNull();
    expect(add).toHaveBeenCalledWith('beforeunload', expect.any(Function));

    const handler = add.mock.calls.find(
      (call) => call[0] === 'beforeunload'
    )?.[1];

    release();

    await screen.findByText('묶음정리 완료');
    expect(remove).toHaveBeenCalledWith('beforeunload', handler);
  });

  it('보드를 다시 받는 중엔 누를 수 없다', () => {
    mockBoardState = { isFetching: true, isPaused: false, isError: false };
    mockGroups = [todayGroup('g1')];
    const { rerender } = render(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(true);

    mockBoardState = { isFetching: false, isPaused: false, isError: false };
    rerender(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(false);
  });

  it('오프라인이라 보드 조회가 멈춰 있으면 누를 수 없다', () => {
    mockBoardState = { isFetching: false, isPaused: true, isError: false };
    mockGroups = [todayGroup('g1')];
    render(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(true);
  });

  it('보드를 받지 못하면 오류와 다시 불러오기를 보이고 받으면 풀린다', async () => {
    mockBoardState = { isFetching: false, isPaused: false, isError: true };
    mockGroups = [todayGroup('g1')];
    const { rerender } = render(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('묶을 주문을 불러오지 못했습니다.')).toBeTruthy();

    await userEvent.click(
      screen.getByRole('button', { name: '다시 불러오기' })
    );

    expect(mockRefetch).toHaveBeenCalledTimes(1);

    mockBoardState = { isFetching: false, isPaused: false, isError: false };
    rerender(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(false);
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
  });

  it('다시 확인 중엔 진행 창을 닫아도 누를 수 없다', async () => {
    let answered: () => void = () => undefined;

    mockMutateAsync
      .mockRejectedValueOnce(networkError())
      .mockResolvedValueOnce(completedResponse())
      .mockImplementationOnce(
        () =>
          new Promise((ok) => {
            answered = () => ok(completedResponse());
          })
      );
    mockGroups = [todayGroup('g1'), todayGroup('g2')];
    render(<ConsolidationTemplate />);
    await userEvent.click(mergeButton());
    await screen.findByText('묶음정리 완료');
    await userEvent.click(screen.getByRole('button', { name: '다시 확인' }));
    await userEvent.click(screen.getByRole('button', { name: '확인' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(mergeButton().hasAttribute('disabled')).toBe(true);

    mockGroups = [todayGroup('g3')];
    await act(async () => answered());

    expect(mergeButton().hasAttribute('disabled')).toBe(false);
  });

  it('묶을 게 없으면 버튼이 막힌다', () => {
    mockGroups = [memoGroup('g3')];
    render(<ConsolidationTemplate />);

    expect(mergeButton().hasAttribute('disabled')).toBe(true);
    expect(screen.getByRole('button', { name: '보고 합치기' })).toBeTruthy();
  });

  it('응답을 못 받은 묶음은 다음 묶음발송정리에서 빠진다', async () => {
    mockMutateAsync.mockRejectedValueOnce(networkError());
    mockGroups = [todayGroup('g1'), todayGroup('g2')];
    render(<ConsolidationTemplate />);
    await userEvent.click(mergeButton());
    await screen.findByText(/^확인 필요/);

    expect(screen.getByText(/확인이 필요한 묶음이 1건 있습니다/)).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '확인' }));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText(/확인 필요 1묶음/)).toBeTruthy();
  });

  it('실패와 확인 필요는 표로 남기고 확인 필요만 다시 확인한다', async () => {
    mockMutateAsync
      .mockRejectedValueOnce(conflictError())
      .mockRejectedValueOnce(networkError());
    mockGroups = [todayGroup('g1'), todayGroup('g2')];
    render(<ConsolidationTemplate />);
    await userEvent.click(mergeButton());

    const dialog = within(await screen.findByRole('dialog'));

    await dialog.findByText('묶음정리 완료');
    expect(dialog.getByText(/2건 중 0건을 합쳤어요/)).toBeTruthy();

    const failedRow = dialog.getByRole('row', { name: /#G1A/ });
    const heldRow = dialog.getByRole('row', { name: /#G2A/ });

    expect(within(failedRow).getByText(/^실패/)).toBeTruthy();
    expect(within(failedRow).queryByRole('button')).toBeNull();

    await userEvent.click(
      within(heldRow).getByRole('button', { name: '다시 확인' })
    );

    await waitFor(() => expect(mockMutateAsync).toHaveBeenCalledTimes(3));
    expect(mockMutateAsync.mock.calls[2][0]).toBe(
      mockMutateAsync.mock.calls[1][0]
    );
    expect(await dialog.findByText(/2건 중 1건을 합쳤어요/)).toBeTruthy();
  });

  it('결과 보기는 진행 창을 끝난 상태로 다시 연다', async () => {
    mockMutateAsync.mockRejectedValueOnce(networkError());
    mockGroups = [todayGroup('g1')];
    render(<ConsolidationTemplate />);
    await userEvent.click(mergeButton());
    await userEvent.click(await screen.findByRole('button', { name: '확인' }));

    expect(screen.queryByRole('dialog')).toBeNull();

    await userEvent.click(screen.getByRole('button', { name: '결과 보기' }));

    const dialog = within(screen.getByRole('dialog'));

    expect(dialog.getByText('묶음정리 완료')).toBeTruthy();
    expect(dialog.getByRole('button', { name: '다시 확인' })).toBeTruthy();
  });
});

describe('직접 확인', () => {
  it('묶지 않은 이유를 보이고 기능은 묶음의 다른 상자를 미리 고른 시트를 연다', async () => {
    const waybilled = todayGroup('g5');

    waybilled.shipments = [
      waybilled.shipments[0],
      box('g5b', today, { waybillTrackingNo: '1234' }),
    ];
    mockGroups = [memoGroup('g3'), waybilled];
    render(<ConsolidationTemplate />);

    const table = within(screen.getByRole('table', { name: '직접 확인' }));

    expect(table.getByText('배송 메모가 서로 다름')).toBeTruthy();
    expect(table.getByText('송장 발급됨')).toBeTruthy();

    await userEvent.click(table.getByRole('button', { name: '보고 합치기' }));

    expect(mockSheet).toHaveBeenLastCalledWith(
      expect.objectContaining({
        shipmentId: 'g3a',
        preselect: ['g3b'],
        warehouseId: 'wh-1',
      })
    );
    expect(table.getByRole('button', { name: '되돌리고 합치기' })).toBeTruthy();
  });

  it('직접 확인할 묶음이 없으면 표를 그리지 않는다', () => {
    mockGroups = [todayGroup('g1')];
    render(<ConsolidationTemplate />);

    expect(screen.queryByRole('table', { name: '직접 확인' })).toBeNull();
  });
});

describe('주문일자', () => {
  it('오늘로 시작하고 바꾸면 그 날짜의 묶음과 내역을 본다', () => {
    mockGroups = [todayGroup('g1'), yesterdayGroup('g4')];
    render(<ConsolidationTemplate />);

    const input = screen.getByLabelText('주문일자');

    expect(input.getAttribute('value')).toBe(kstDateKey(today));
    expect(mockHistory).toHaveBeenLastCalledWith({
      initialDate: kstDateKey(today),
    });

    fireEvent.change(input, { target: { value: kstDateKey(yesterday) } });

    expect(screen.getByText(/묶음 1개를 묶습니다/)).toBeTruthy();
    expect(mockHistory).toHaveBeenLastCalledWith({
      initialDate: kstDateKey(yesterday),
    });
  });
});

describe('묶음정리 내역 권한', () => {
  const NO_ORDER_READ =
    '주문 내역을 볼 권한이 없어 묶음정리 내역은 보이지 않습니다.';

  it('주문 내역 권한이 있으면 내역을 그린다', () => {
    render(<ConsolidationTemplate />);

    expect(mockHistory).toHaveBeenCalled();
    expect(screen.queryByText(NO_ORDER_READ)).toBeNull();
  });

  it('주문 내역 권한이 없으면 내역 대신 안내를 단다', () => {
    mockPermissions = { loading: false, denied: ['order.order.read'] };
    render(<ConsolidationTemplate />);

    expect(mockHistory).not.toHaveBeenCalled();
    expect(screen.getByText(NO_ORDER_READ)).toBeTruthy();
  });

  it('권한을 확인하는 동안은 둘 다 그리지 않는다', () => {
    mockPermissions = { loading: true, denied: [] };
    render(<ConsolidationTemplate />);

    expect(mockHistory).not.toHaveBeenCalled();
    expect(screen.queryByText(NO_ORDER_READ)).toBeNull();
  });
});

describe('들어온 창고', () => {
  afterEach(() => {
    mockParams = new URLSearchParams();
  });

  it('주소의 창고로 합칠 주문을 연다', () => {
    mockParams = new URLSearchParams('warehouseId=wh-2');
    render(<ConsolidationTemplate />);

    expect(mockBoardWarehouse).toHaveBeenLastCalledWith('wh-2');
  });

  it('없는 창고를 받으면 기본 창고로 연다', () => {
    mockParams = new URLSearchParams('warehouseId=gone');
    render(<ConsolidationTemplate />);

    expect(mockBoardWarehouse).toHaveBeenLastCalledWith('wh-1');
  });

  it('주소에 창고가 없으면 기본 창고로 연다', () => {
    render(<ConsolidationTemplate />);

    expect(mockBoardWarehouse).toHaveBeenLastCalledWith('wh-1');
  });
});
