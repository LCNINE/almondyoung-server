/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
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
import { toast } from 'sonner';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import type {
  InboundReceiptHistoryDto,
  InboundReceiptHistoryLineDto,
} from '@/lib/types/dto/inventory';
import { HistoryTab } from './index';

let mockSearch = '';
const mockReplace = jest.fn();
const mockRouter = { replace: mockReplace, push: jest.fn() };

jest.mock('next/navigation', () => ({
  useRouter: () => mockRouter,
  usePathname: () => '/inventory/inbound',
  useSearchParams: () => new URLSearchParams(mockSearch),
}));

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    receipts: jest.fn(),
    workLogs: jest.fn(),
    cancel: jest.fn(),
  },
}));

jest.mock('@/components/data-table', () => ({
  DataTable: () => null,
}));

let mockOnDetail: (row: { id: string }) => void = () => undefined;

jest.mock('@/hooks/table/columns/use-inbound-history-table-columns', () => ({
  useInboundHistoryTableColumns: (options: {
    onDetail: (row: { id: string }) => void;
  }) => {
    mockOnDetail = options.onDetail;

    return [];
  },
}));

jest.mock('@/hooks/table/filters/use-inbound-history-table-filters', () => ({
  useInboundHistoryTableFilters: () => [],
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const W = '22222222-2222-4222-8222-222222222222';
const receipts = jest.mocked(inboundClient.receipts);

const line = (
  over: Partial<InboundReceiptHistoryLineDto> = {}
): InboundReceiptHistoryLineDto => ({
  id: 'l-1',
  receiptId: 'r-1',
  skuId: '0b6f0d38-6a3a-4a51-9f3e-2b0c9d1e7a10',
  quantity: 3,
  originLocationId: 'loc-1',
  originLocationCode: 'Z-02-09',
  isStagingOrigin: false,
  pendingQty: 3,
  eventId: 'e-1',
  memo: null,
  returnedQty: 0,
  canceledQty: 0,
  putawayFromOriginQty: 0,
  source: 'direct',
  skuName: '핑크',
  groupName: '필튜브',
  canCancel: true,
  cancelBlockReason: null,
  createdAt: '2026-12-22T01:05:00.000Z',
  updatedAt: '2026-12-22T01:05:00.000Z',
  ...over,
});

const receipt = (
  lines: InboundReceiptHistoryLineDto[],
  id = 'r-1'
): InboundReceiptHistoryDto => ({
  id,
  method: 'simple',
  warehouseId: W,
  locationId: null,
  occurredAt: '2026-12-22T01:05:00.000Z',
  status: 'posted',
  totalQuantity: 5,
  journalId: null,
  actorId: null,
  createdAt: '2026-12-22T01:05:00.000Z',
  updatedAt: '2026-12-22T01:05:00.000Z',
  lines,
});

const LINKED = `tab=history&warehouseId=${W}&receiptId=r-1&lineId=l-2`;

let client: QueryClient;

function open(search: string) {
  mockSearch = search;
  client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <HistoryTab />
    </QueryClientProvider>
  );
}

const linkedCalls = () =>
  receipts.mock.calls.map(([query]) => query).filter((q) => q?.receiptId);

beforeEach(() => {
  jest.clearAllMocks();
  mockAllowed = true;
  jest
    .mocked(inboundClient.workLogs)
    .mockResolvedValue({ total: 0, items: [] });
  receipts.mockImplementation(async (query) =>
    query?.receiptId
      ? {
          total: 1,
          items: [
            receipt([
              line(),
              line({ id: 'l-2', skuName: '블루', quantity: 2 }),
            ]),
          ],
        }
      : { total: 0, items: [] }
  );
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe('주소로 들어온 입고 회차', () => {
  it('그 회차를 따로 불러 상세를 열고 고른 줄을 강조한 뒤 입고 취소 창을 연다', async () => {
    open(LINKED);

    const mark = await screen.findByText('입출고 목록에서 고른 기록');

    expect(linkedCalls()).toEqual([
      { warehouseId: W, receiptId: 'r-1', status: 'all', limit: 1 },
    ]);
    screen.getByText('입고 상세');

    const picked = mark.closest('.rounded-md');

    expect(picked?.className).toContain('border-2');
    expect(picked?.className).toContain('border-[#1c84c6]');
    expect(picked?.className).toContain('bg-[#eef6fc]');
    expect(picked?.textContent).toContain('필튜브 블루');
    expect(
      screen.getByText('필튜브 핑크').closest('.rounded-md')?.className
    ).not.toContain('bg-[#eef6fc]');

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });

    expect(dialog.textContent).toContain('2개');
  });

  it('입고 취소 창만 닫으면 상세는 남고 다시 열리지 않는다', async () => {
    open(LINKED);

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });

    await userEvent.click(within(dialog).getByText('닫기'));

    await waitFor(() =>
      expect(screen.queryByRole('dialog', { name: '입고 취소' })).toBeNull()
    );
    screen.getByText('입고 상세');
    screen.getByText('입출고 목록에서 고른 기록');
    expect(mockReplace).not.toHaveBeenCalled();
  });

  it('상세를 닫으면 주소에서 회차와 줄만 지운다', async () => {
    mockAllowed = false;
    open(LINKED);

    await screen.findByText('입출고 목록에서 고른 기록');
    await userEvent.keyboard('{Escape}');

    expect(mockReplace).toHaveBeenCalledWith(
      `/inventory/inbound?tab=history&warehouseId=${W}`
    );
  });

  it('취소할 권한이 없으면 강조만 하고 입고 취소 창은 열지 않는다', async () => {
    mockAllowed = false;
    open(LINKED);

    await screen.findByText('입출고 목록에서 고른 기록');
    expect(screen.queryByRole('dialog', { name: '입고 취소' })).toBeNull();
  });

  it('선적 입고 줄은 강조만 한다', async () => {
    receipts.mockResolvedValue({
      total: 1,
      items: [receipt([line({ id: 'l-2', source: 'inbound_shipment' })])],
    });
    open(LINKED);

    await screen.findByText('입출고 목록에서 고른 기록');
    expect(screen.queryByRole('dialog', { name: '입고 취소' })).toBeNull();
  });

  it('회차를 찾지 못하면 알리고 주소를 정리한다', async () => {
    receipts.mockResolvedValue({ total: 0, items: [] });
    open(LINKED);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('입고 기록을 찾지 못했어요')
    );
    expect(mockReplace).toHaveBeenCalledWith(
      `/inventory/inbound?tab=history&warehouseId=${W}`
    );
    expect(screen.queryByText('입고 상세')).toBeNull();
  });

  it('주소에 회차가 없으면 따로 부르지 않고 상세도 열지 않는다', async () => {
    open('tab=history');

    await waitFor(() => expect(receipts).toHaveBeenCalled());
    expect(linkedCalls()).toEqual([]);
    expect(screen.queryByText('입고 상세')).toBeNull();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('이름을 모르는 줄은 식별자 앞자리를 보인다', async () => {
    receipts.mockResolvedValue({
      total: 1,
      items: [
        receipt([
          line({ id: 'l-2', skuName: undefined, groupName: undefined }),
        ]),
      ],
    });
    mockAllowed = false;
    open(LINKED);

    await screen.findByText('0b6f0d38…');
  });

  it('목록에서 연 회차의 취소 창은 주소의 회차가 도착하면 닫히고 요청이 나가지 않는다', async () => {
    let arrive: () => void = () => undefined;
    const waiting = new Promise<void>((done) => {
      arrive = done;
    });

    receipts.mockImplementation(async (query) => {
      if (!query?.receiptId) {
        return {
          total: 1,
          items: [
            receipt(
              [line({ id: 'b-1', receiptId: 'r-9', skuName: '그린' })],
              'r-9'
            ),
          ],
        };
      }

      await waiting;

      return { total: 1, items: [receipt([line()])] };
    });
    open(`tab=history&warehouseId=${W}&receiptId=r-1`);

    await waitFor(() => expect(receipts).toHaveBeenCalledTimes(2));
    await act(async () => mockOnDetail({ id: 'r-9' }));
    await screen.findByText('필튜브 그린');
    await userEvent.click(screen.getByRole('button', { name: '취소' }));

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });

    expect(dialog.textContent).toContain('필튜브 그린 3개');

    await act(async () => arrive());

    await screen.findByText('필튜브 핑크');
    expect(screen.queryByText('필튜브 그린')).toBeNull();
    expect(screen.queryByRole('dialog', { name: '입고 취소' })).toBeNull();
    expect(inboundClient.cancel).not.toHaveBeenCalled();
  });

  it('취소 창이 열린 뒤 다시 읽어 적치 수량이 생기면 입고 취소가 꺼진다', async () => {
    open(LINKED);

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '입고 취소',
    });

    expect(submit.disabled).toBe(false);

    receipts.mockResolvedValue({
      total: 1,
      items: [
        receipt([
          line({
            id: 'l-2',
            skuName: '블루',
            quantity: 2,
            putawayFromOriginQty: 2,
            canCancel: false,
            cancelBlockReason: 'PUTAWAY_EXISTS',
          }),
        ]),
      ],
    });
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await within(dialog).findByText('이미 2개를 적치해서 취소할 수 없어요');
    expect(submit.disabled).toBe(true);
  });

  it('회차를 불러오다 오류가 나면 알리기만 하고 주소는 그대로 둔다', async () => {
    receipts.mockImplementation(async (query) => {
      if (query?.receiptId) throw new Error('Network Error');

      return { total: 0, items: [] };
    });
    open(LINKED);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('입고 기록을 불러오지 못했어요')
    );
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(mockReplace).not.toHaveBeenCalled();
    expect(screen.queryByText('입고 상세')).toBeNull();
  });
});
