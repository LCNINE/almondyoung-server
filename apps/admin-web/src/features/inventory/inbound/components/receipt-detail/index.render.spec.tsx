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
import { ReceiptDetail } from './index';

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    receipts: jest.fn(),
    workLogs: jest.fn(),
    cancel: jest.fn(),
    return: jest.fn(),
    lines: { memo: jest.fn() },
  },
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
  useCan: () => ({ status: 'ready', allowed: true }),
}));

const mockUsers = {
  data: { data: [{ id: 'u-1', username: '김물류', loginId: 'kim' }] },
};

jest.mock('@/lib/services/users/queries', () => ({
  useAdminUsersByIds: () => mockUsers,
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const W = '22222222-2222-4222-8222-222222222222';
const receipts = jest.mocked(inboundClient.receipts);
const workLogs = jest.mocked(inboundClient.workLogs);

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
  lines: InboundReceiptHistoryLineDto[]
): InboundReceiptHistoryDto => ({
  id: 'r-1',
  method: 'simple',
  warehouseId: W,
  locationId: null,
  occurredAt: '2026-12-22T01:05:00.000Z',
  status: 'posted',
  totalQuantity: 20,
  journalId: null,
  actorId: 'u-1',
  createdAt: '2026-12-22T01:05:00.000Z',
  updatedAt: '2026-12-22T01:05:00.000Z',
  lines,
});

const give = (...lines: InboundReceiptHistoryLineDto[]) =>
  receipts.mockResolvedValue({ total: 1, items: [receipt(lines)] });

const blue = line({ id: 'l-2', skuName: '블루', memo: '상자 찌그러짐' });
const onClose = jest.fn();
let client: QueryClient;

function open(lineId?: string) {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });

  return render(
    <QueryClientProvider client={client}>
      <ReceiptDetail
        warehouseId={W}
        receiptId="r-1"
        lineId={lineId}
        onClose={onClose}
      />
    </QueryClientProvider>
  );
}

const items = async () => {
  const list = await screen.findByRole('list', { name: '함께 입고한 상품' });

  return within(list).getAllByRole('listitem');
};

const names = (item: HTMLElement) =>
  within(item)
    .queryAllByRole('button')
    .map((button) => button.textContent);

beforeEach(() => {
  jest.clearAllMocks();
  mockAllowed = true;
  give(line(), blue);
  workLogs.mockResolvedValue({
    total: 1,
    items: [
      {
        id: 'w-1',
        type: 'INBOUND',
        timestamp: '2026-12-22T01:05:00.000Z',
        receiptId: 'r-1',
        lineId: null,
        skuId: null,
        warehouseId: W,
        fromLocationId: null,
        toLocationId: null,
        quantity: 20,
        method: 'simple',
        reason: null,
        eventId: null,
        canceledAt: null,
        skuName: null,
        fromLocationName: null,
        toLocationName: null,
      },
    ],
  });
});

afterEach(() => {
  cleanup();
  client.clear();
});

describe('입고 상세', () => {
  it('그 입고만 불러 요약과 작업 로그를 한글로 보인다', async () => {
    open('l-2');

    const logs = await screen.findByRole('table', { name: '작업 로그' });
    const dialog = screen.getByRole('dialog', { name: '입고 상세' });

    expect(receipts).toHaveBeenCalledWith({
      warehouseId: W,
      receiptId: 'r-1',
      status: 'all',
      limit: 1,
    });
    expect(workLogs).toHaveBeenCalledWith({
      warehouseId: W,
      receiptId: 'r-1',
      limit: 100,
    });
    within(dialog).getByText('직접 입고');
    within(dialog).getByText('김물류');
    within(dialog).getByText('20개');
    within(dialog).getByText('함께 입고한 상품 2개');
    within(dialog).getByText('메모: 상자 찌그러짐');
    expect(
      within(logs)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    ).toEqual(['2026-12-22 10:05', '입고', '상품 2개', '20', '-']);
    expect(dialog.textContent).not.toContain('posted');
    expect(dialog.textContent).not.toContain('Invalid Date');
  });

  it('누른 줄만 파란 테두리로 보이고 취소 창은 저절로 열리지 않는다', async () => {
    open('l-2');

    const [first, second] = await items();

    expect(second.className).toContain('border-[#1c84c6]');
    expect(second.textContent).toContain('블루');
    expect(first.className).not.toContain('border-[#1c84c6]');
    expect(screen.queryByRole('dialog', { name: '입고 취소' })).toBeNull();
  });

  it('단추는 회송·취소·메모뿐이다', async () => {
    open();

    const [first] = await items();

    expect(names(first)).toEqual(['회송', '취소', '메모']);
    expect(screen.queryByRole('button', { name: '적치' })).toBeNull();
  });

  it('선적 상자 입고는 메모만 두고 물류앱을 안내한다', async () => {
    give(line({ source: 'inbound_shipment' }));
    open();

    const [first] = await items();

    expect(names(first)).toEqual(['메모']);
    within(first).getByText('선적 상자 입고는 물류앱에서 상자째 취소해요');
    screen.getByText('선적 상자 입고');
  });

  it('취소된 줄의 단추는 꺼져 있다', async () => {
    give(line({ canceledQty: 3, pendingQty: 0 }));
    open();

    const [first] = await items();
    const buttons = within(first).getAllByRole<HTMLButtonElement>('button');

    expect(buttons.map((button) => button.disabled)).toEqual([
      true,
      true,
      true,
    ]);
    within(first).getByText('3개 · 취소됨');
  });

  it('권한이 없으면 단추가 없다', async () => {
    mockAllowed = false;
    open();

    const [first] = await items();

    expect(names(first)).toEqual([]);
  });

  it('없는 입고면 한 번 알리고 닫는다', async () => {
    receipts.mockResolvedValue({ total: 0, items: [] });
    open();

    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(toast.error).toHaveBeenCalledWith('입고 기록을 찾지 못했어요');
  });

  it('불러오지 못하면 닫지 않고 다시 시도하게 한다', async () => {
    receipts.mockRejectedValueOnce(new Error('Network Error'));
    open();

    await screen.findByText('입고 기록을 불러오지 못했어요');
    expect(onClose).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    expect(await items()).toHaveLength(2);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('작업 로그만 불러오지 못하면 상품은 그대로 보인다', async () => {
    workLogs.mockRejectedValue(new Error('Network Error'));
    open();

    await screen.findByText('작업 로그를 불러오지 못했어요');
    expect(await items()).toHaveLength(2);
  });

  it('메모를 저장하면 상세와 뒤 목록을 다시 읽는다', async () => {
    open();

    const [first] = await items();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    await userEvent.click(within(first).getByRole('button', { name: '메모' }));
    await userEvent.click(await screen.findByRole('button', { name: '저장' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbounds'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
  });

  it('회송하면 상세와 뒤 목록을 다시 읽는다', async () => {
    open();

    const [first] = await items();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    await userEvent.click(within(first).getByRole('button', { name: '회송' }));

    const dialog = await screen.findByRole('dialog', { name: '회송 처리' });

    await userEvent.click(within(dialog).getByRole('button', { name: '회송' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbounds'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
  });

  it('취소 창이 열린 뒤 다시 읽어 적치 수량이 생기면 입고 취소가 꺼진다', async () => {
    open();

    const [first] = await items();

    await userEvent.click(within(first).getByRole('button', { name: '취소' }));

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '입고 취소',
    });

    expect(submit.disabled).toBe(false);

    give(line({ putawayFromOriginQty: 2, canCancel: false }));
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await within(dialog).findByText('이미 2개를 적치해서 취소할 수 없어요');
    expect(submit.disabled).toBe(true);
  });

  it('닫기를 누르면 알린다', async () => {
    open();
    await items();
    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
