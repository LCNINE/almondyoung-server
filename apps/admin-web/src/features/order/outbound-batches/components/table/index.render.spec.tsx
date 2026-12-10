/** @jest-environment jsdom */
import { cleanup, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OutboundBatchV2ListItem } from '@/lib/types/dto/fulfillment';
import { OutboundBatchesTable } from '.';

let mockBatches: OutboundBatchV2ListItem[] = [];
let mockBatchIdParam: string | null = null;
const mockQueries: Array<Record<string, unknown>> = [];

jest.mock('next/navigation', () => ({
  useSearchParams: () => ({
    get: (key: string) => (key === 'batchId' ? mockBatchIdParam : null),
  }),
  useRouter: () => ({ replace: jest.fn() }),
  usePathname: () => '/order/outbound-batches',
}));

jest.mock('@/lib/services/inventory/queries', () => ({
  useWarehouses: () => ({
    data: [
      { id: '019d0001-0001-7000-a000-000000000001', name: '부천 물류창고' },
    ],
  }),
}));

jest.mock('@/lib/services/orders', () => ({
  useCreateOutboundBatchV2: Object.assign(() => ({}), {
    permission: ['fulfillment.warehouse.operate'],
  }),
  useOutboundBatchesV2: (query: Record<string, unknown>) => {
    mockQueries.push(query);
    return { data: mockBatches, isLoading: false, error: null };
  },
}));

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));

jest.mock('../create-batch-dialog', () => ({ CreateBatchDialog: () => null }));

jest.mock('../batch-detail-drawer', () => ({
  BatchDetailDrawer: ({ batchId }: { batchId: string }) => (
    <div>서랍 {batchId}</div>
  ),
}));

const batch = (
  over: Partial<OutboundBatchV2ListItem>
): OutboundBatchV2ListItem => ({
  id: 'b-1',
  batchNumber: 'OB-1',
  name: '11/24 개별피킹 13:11:37',
  warehouseId: '019d0001-0001-7000-a000-000000000001',
  status: 'completed',
  pickingMethod: 'individual',
  cartCapacity: null,
  totalItems: 36,
  totalQty: 156,
  totalBoxes: 36,
  statusCounts: { completed: 36 },
  scheduledPickingAt: null,
  createdAt: '2026-11-24T04:11:37.000Z',
  ...over,
});

beforeEach(() => {
  mockBatchIdParam = null;
  mockQueries.length = 0;
  mockBatches = [
    batch({ id: 'done', name: '완료 배치' }),
    batch({
      id: 'open',
      name: '진행 배치',
      status: 'picking',
      totalBoxes: 4,
      statusCounts: { picking: 2, completed: 1, ready_to_pack: 1 },
    }),
    batch({
      id: 'cancel',
      name: '취소 배치',
      status: 'canceled',
      totalItems: 0,
      totalQty: 0,
      totalBoxes: 0,
      statusCounts: { excluded: 4 },
    }),
  ];
});

afterEach(cleanup);

describe('OutboundBatchesTable', () => {
  it('opens on the in-progress tab with the warehouse name and per-tab counts', () => {
    render(<OutboundBatchesTable />);

    expect(screen.getByText('진행 배치')).toBeTruthy();
    expect(screen.queryByText('완료 배치')).toBeNull();
    expect(screen.queryByText('취소 배치')).toBeNull();
    expect(screen.getByRole('button', { name: '진행 중 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '취소 1' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '전체 3' })).toBeTruthy();
    const row = screen.getByText('진행 배치').closest('tr') as HTMLElement;
    expect(within(row).getByText('1 / 4')).toBeTruthy();
    expect(screen.queryByText(/019d0001/)).toBeNull();
  });

  it('switches tabs and totals the visible rows', async () => {
    render(<OutboundBatchesTable />);

    await userEvent.click(screen.getByRole('button', { name: '취소 1' }));
    const row = screen.getByText('취소 배치').closest('tr') as HTMLElement;
    expect(within(row).getByText('0 / 0')).toBeTruthy();
    expect(screen.getByText('합계 1개 배치')).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '전체 3' }));
    expect(screen.getByText('합계 3개 배치')).toBeTruthy();
    expect(screen.getByText('37 / 40')).toBeTruthy();
  });

  it('asks the server for three months by default and only searches on the button', async () => {
    render(<OutboundBatchesTable />);
    const first = mockQueries.at(-1);
    expect(first?.createdFrom).toEqual(expect.any(String));
    expect(first?.createdTo).toEqual(expect.any(String));

    await userEvent.click(screen.getByRole('button', { name: '오늘' }));
    expect(mockQueries.at(-1)).toEqual(first);

    await userEvent.click(screen.getByRole('button', { name: '검색' }));
    expect(mockQueries.at(-1)?.createdFrom).not.toEqual(first?.createdFrom);
  });

  it('blocks a search whose start date is after its end date', async () => {
    render(<OutboundBatchesTable />);
    const start = screen.getByLabelText('시작일');
    await userEvent.clear(start);
    await userEvent.type(start, '2099-01-01');

    expect(
      (screen.getByRole('button', { name: '검색' }) as HTMLButtonElement)
        .disabled
    ).toBe(true);
  });

  it('marks the chosen period and tab for assistive technology', async () => {
    render(<OutboundBatchesTable />);

    expect(
      screen.getByRole('button', { name: '3개월' }).getAttribute('aria-pressed')
    ).toBe('true');
    expect(
      screen
        .getByRole('button', { name: '진행 중 1' })
        .getAttribute('aria-pressed')
    ).toBe('true');
  });

  it('shows an empty line when the tab has no batches', async () => {
    mockBatches = [batch({ id: 'done', name: '완료 배치' })];
    render(<OutboundBatchesTable />);

    expect(screen.getByText('이 조건에 맞는 배치가 없어요.')).toBeTruthy();
  });

  it('opens the drawer from the details button and from ?batchId=', async () => {
    render(<OutboundBatchesTable />);
    await userEvent.click(screen.getByRole('button', { name: '내역보기' }));
    expect(screen.getByText('서랍 open')).toBeTruthy();

    cleanup();
    mockBatchIdParam = 'elsewhere';
    render(<OutboundBatchesTable />);
    expect(screen.getByText('서랍 elsewhere')).toBeTruthy();
  });
});
