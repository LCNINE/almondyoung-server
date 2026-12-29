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
  InboundReceiptsResponse,
  StockHolderDto,
} from '@/lib/types/dto/inventory';
import { lineStateOf } from '../../lib/__fixtures__/line-state';
import { RESEND_NOTICE, UNSURE_CLOSED } from '../../lib/receipt-line-cancel';
import { ReceiptDetail } from './index';

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: {
    receipts: jest.fn(),
    workLogs: jest.fn(),
    cancel: jest.fn(),
    return: jest.fn(),
    lines: { memo: jest.fn(), state: jest.fn() },
  },
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

let mockAllowed = true;

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: () => mockAllowed,
    blockedReason: () =>
      mockAllowed ? null : '이 작업에는 권한이 필요합니다.',
  }),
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
const lineState = jest.mocked(inboundClient.lines.state);

const can = (quantity: number, heldBy: StockHolderDto[] = []) =>
  lineState.mockResolvedValue(
    lineStateOf({
      cancelableQty: quantity,
      returnableQty: quantity,
      cancelReservations: { heldBy },
    })
  );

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
): InboundReceiptHistoryDto => {
  const voided = lines.every((item) => item.canceledQty >= item.quantity);

  return {
    id: 'r-1',
    method: 'simple',
    warehouseId: W,
    locationId: null,
    occurredAt: '2026-12-22T01:05:00.000Z',
    status: voided ? 'voided' : 'posted',
    totalQuantity: voided
      ? 0
      : lines.reduce((sum, item) => sum + item.quantity, 0),
    journalId: null,
    actorId: 'u-1',
    createdAt: '2026-12-22T01:05:00.000Z',
    updatedAt: '2026-12-22T01:05:00.000Z',
    lines,
  };
};

const give = (...lines: InboundReceiptHistoryLineDto[]) =>
  receipts.mockResolvedValue({ total: 1, items: [receipt(lines)] });

const blue = line({ id: 'l-2', skuName: '블루', memo: '상자 찌그러짐' });
const onClose = jest.fn();
let client: QueryClient;

function open(lineId?: string) {
  client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: 5 * 60 * 1000 } },
  });

  return show(lineId);
}

const ui = (lineId?: string) => (
  <QueryClientProvider client={client}>
    <ReceiptDetail
      warehouseId={W}
      receiptId="r-1"
      lineId={lineId}
      onClose={onClose}
    />
  </QueryClientProvider>
);

const show = (lineId?: string) => render(ui(lineId));

const items = async () => {
  const list = await screen.findByRole('list', { name: '함께 입고한 상품' });

  return within(list).getAllByRole('listitem');
};

const names = (item: HTMLElement) =>
  within(item)
    .queryAllByRole('button')
    .map((button) => button.textContent);

const MEMO = '메모 (최대 255자)';

const openAction = (name: string) =>
  userEvent.click(screen.getByRole('button', { name }));

const button = (title: string, ...names: string[]) =>
  within(
    screen.getByRole('dialog', { name: title })
  ).getByRole<HTMLButtonElement>('button', {
    name: (name) => names.includes(name),
  });

const press = (title: string, name: string) =>
  userEvent.click(button(title, name));

const field = (label: string) => screen.getByLabelText<HTMLInputElement>(label);

const fill = async (label: string, value: string) => {
  await userEvent.clear(field(label));
  await userEvent.type(field(label), value);
};

const overlay = () => {
  const found = document.querySelector('[data-slot="dialog-overlay"]');

  if (!found) throw new Error('창 바깥 영역이 없어요');

  return found;
};

beforeEach(() => {
  jest.clearAllMocks();
  mockAllowed = true;
  give(line(), blue);
  can(3);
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
        quantity: 6,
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

    expect(receipts.mock.calls[0][0]).toEqual({
      warehouseId: W,
      receiptId: 'r-1',
      status: 'all',
      limit: 1,
    });
    expect(workLogs.mock.calls[0][0]).toEqual({
      warehouseId: W,
      receiptId: 'r-1',
      limit: 100,
    });
    within(dialog).getByText('직접 입고');
    within(dialog).getByText('김물류');
    within(dialog).getByText('6개');
    within(dialog).getByText('함께 입고한 상품 2개');
    within(dialog).getByText('메모: 상자 찌그러짐');
    expect(
      within(logs)
        .getAllByRole('cell')
        .map((cell) => cell.textContent)
    ).toEqual(['2026-12-22 10:05', '입고', '입고 전체', '6', '-']);
    expect(dialog.textContent).not.toContain('posted');
    expect(dialog.textContent).not.toContain('Invalid Date');
  });

  it('이름을 모르는 줄은 식별자 앞자리를 보인다', async () => {
    give(line({ skuName: undefined, groupName: undefined }));
    open();

    const [first] = await items();

    within(first).getByText('0b6f0d38…');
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
    expect(screen.queryByRole('button', { name: /적치/ })).toBeNull();
  });

  it('선적 상자 입고는 취소만 빼고 물류앱을 안내한다', async () => {
    give(line({ source: 'inbound_shipment' }));
    open();

    const [first] = await items();

    expect(names(first)).toEqual(['회송', '메모']);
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
    screen.getByRole('row', { name: '총 수량 3개' });
  });

  it('일부만 취소된 줄은 취소한 수량을 보이고 단추를 계속 쓸 수 있다', async () => {
    give(line({ canceledQty: 1, pendingQty: 2 }));
    open();

    const [first] = await items();

    within(first).getByText('3개 · 1개 취소 · Z-02-09 선반에 넣음');
    expect(
      within(first)
        .getAllByRole<HTMLButtonElement>('button')
        .some((item) => item.disabled)
    ).toBe(false);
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

    await userEvent.click(
      within(first).getByRole('button', { name: '필튜브 핑크 메모' })
    );
    await userEvent.click(await screen.findByRole('button', { name: '저장' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbounds'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
  });

  it('회송하면 상세와 뒤 목록을 다시 읽는다', async () => {
    open();

    const [first] = await items();
    const invalidate = jest.spyOn(client, 'invalidateQueries');

    await userEvent.click(
      within(first).getByRole('button', { name: '필튜브 핑크 회송' })
    );

    const dialog = await screen.findByRole('dialog', { name: '회송' });

    await userEvent.click(within(dialog).getByRole('button', { name: '회송' }));

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbounds'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
  });

  it('취소 창이 열린 뒤 다시 읽어 적치 수량이 생기면 입고 취소가 꺼진다', async () => {
    open();

    const [first] = await items();

    await userEvent.click(
      within(first).getByRole('button', { name: '필튜브 핑크 취소' })
    );

    const dialog = await screen.findByRole('dialog', { name: '입고 취소' });
    const submit = within(dialog).getByRole<HTMLButtonElement>('button', {
      name: '입고 취소',
    });

    await waitFor(() => expect(submit.disabled).toBe(false));

    lineState.mockResolvedValue(
      lineStateOf({
        putawayFromOriginQty: 3,
        canCancel: false,
        cancelBlockReason: 'ALREADY_PUTAWAY',
        cancelableQty: 0,
      })
    );
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await within(dialog).findByText('이미 3개를 적치해서 취소할 수 없어요');
    expect(submit.disabled).toBe(true);
  });

  it('작업 로그가 없으면 없다고 말한다', async () => {
    workLogs.mockResolvedValue({ total: 0, items: [] });
    open();

    await screen.findByText('작업 로그가 없어요');
    expect(screen.queryByRole('table', { name: '작업 로그' })).toBeNull();
  });

  it('작업 로그가 100건이면 최근 것만 보인다고 알린다', async () => {
    const { items: logs } = await workLogs();

    workLogs.mockResolvedValue({
      total: 100,
      items: Array.from({ length: 100 }, (_, i) => ({
        ...logs[0],
        id: `w-${i}`,
      })),
    });
    open();

    await screen.findByText('최근 100건만 보여요');
  });

  it('회송은 고른 줄과 넣은 값을 보내고 다시 읽은 상태를 보인다', async () => {
    open();
    await items();
    await openAction('필튜브 블루 회송');
    await fill('회송할 수량', '2');
    await fill('회송 사유 (선택)', '파손');
    give(line(), { ...blue, returnedQty: 2 });
    await press('회송', '회송');

    await screen.findByText('3개 · 2개 회송 · Z-02-09 선반에 넣음');
    expect(jest.mocked(inboundClient.return).mock.calls[0][0]).toMatchObject({
      lineId: 'l-2',
      quantity: 2,
      reason: '파손',
    });
    expect(screen.queryByRole('dialog', { name: '회송' })).toBeNull();
  });

  it('회송이 끊긴 뒤 같은 내용은 같은 키로, 다른 줄은 다른 키로 보내고 실제 상태를 다시 읽는다', async () => {
    const send = jest.mocked(inboundClient.return);
    const keys = () => send.mock.calls.map(([data]) => data.idempotencyKey);

    send
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(new Error('Network Error'));
    open();
    await items();

    const invalidate = jest.spyOn(client, 'invalidateQueries');

    await openAction('필튜브 핑크 회송');
    await fill('회송할 수량', '1');
    give(line({ returnedQty: 1 }), blue);
    await press('회송', '회송');

    await screen.findByText('3개 · 1개 회송 · Z-02-09 선반에 넣음');
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['inbounds'] });
    expect(invalidate).toHaveBeenCalledWith({ queryKey: ['stocks'] });
    await waitFor(() => expect(button('회송', '회송').disabled).toBe(false));

    await press('회송', '회송');
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(button('회송', '회송').disabled).toBe(false));
    await press('회송', '닫기');
    await openAction('필튜브 블루 회송');
    await press('회송', '회송');
    await waitFor(() => expect(toast.success).toHaveBeenCalled());

    const [first, second, third] = keys();

    expect(second).toBe(first);
    expect(third).not.toBe(first);
  });

  it.each([
    ['회송', '회송', '회송', () => inboundClient.return],
    ['취소', '입고 취소', '입고 취소', () => inboundClient.cancel],
    ['메모', '메모 수정', '저장', () => inboundClient.lines.memo],
  ])(
    '%s 창을 연 뒤 권한이 없어지면 이유를 보이고 보내지 않는다',
    async (action, title, submit, api) => {
      const { rerender } = open();

      await items();
      await openAction(`필튜브 핑크 ${action}`);
      expect(button(title, submit).disabled).toBe(false);

      mockAllowed = false;
      rerender(ui());

      within(screen.getByRole('dialog', { name: title })).getByText(
        '이 작업에는 권한이 필요합니다.'
      );
      expect(button(title, submit).disabled).toBe(true);
      await press(title, submit);
      expect(api()).not.toHaveBeenCalled();
    }
  );

  it('회송 사유는 255자까지만 적는다', async () => {
    open();
    await items();
    await openAction('필튜브 핑크 회송');

    expect(field('회송 사유 (선택)').maxLength).toBe(255);
  });

  it('메모를 모두 지우면 다시 읽어도 빈칸이고, 다시 열면 최신 메모다', async () => {
    open();
    await items();
    await openAction('필튜브 블루 메모');
    await userEvent.clear(field(MEMO));
    give(line(), { ...blue, memo: '다른 사람 메모' });
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));
    await screen.findByText('메모: 다른 사람 메모');

    expect(field(MEMO).value).toBe('');

    await press('메모 수정', '취소');
    await openAction('필튜브 블루 메모');

    expect(field(MEMO).value).toBe('다른 사람 메모');
  });

  it('메모는 고른 줄과 넣은 값을 보내고 다시 읽은 메모를 보인다', async () => {
    open();
    await items();
    await openAction('필튜브 블루 메모');
    await fill(MEMO, '새 메모');
    give(line(), { ...blue, memo: '새 메모' });
    await press('메모 수정', '저장');

    await screen.findByText('메모: 새 메모');
    expect(inboundClient.lines.memo).toHaveBeenCalledWith('l-2', {
      memo: '새 메모',
    });
  });

  it('다른 줄의 창을 열면 앞서 넣은 값이 없다', async () => {
    open();
    await items();
    await openAction('필튜브 핑크 회송');
    await fill('회송할 수량', '2');
    await fill('회송 사유 (선택)', '파손');
    await press('회송', '닫기');
    await openAction('필튜브 블루 회송');

    expect(field('회송할 수량').value).toBe('3');
    expect(field('회송 사유 (선택)').value).toBe('');

    await press('회송', '닫기');
    await openAction('필튜브 핑크 메모');
    await fill(MEMO, '쓰다 만 메모');
    await press('메모 수정', '취소');
    await openAction('필튜브 블루 메모');

    expect(field(MEMO).value).toBe('상자 찌그러짐');
  });

  it('회송 수량이 1부터 가능 수량까지의 정수가 아니면 회송이 꺼진다', async () => {
    open();
    await items();
    await openAction('필튜브 핑크 회송');

    for (const value of ['0', '4', '1.5', '-1']) {
      await fill('회송할 수량', value);
      expect(button('회송', '회송').disabled).toBe(true);
    }

    await userEvent.clear(field('회송할 수량'));
    expect(button('회송', '회송').disabled).toBe(true);
    await fill('회송할 수량', '3');
    expect(button('회송', '회송').disabled).toBe(false);
  });

  it('회송할 수 있는 수량이 없으면 회송이 꺼진다', async () => {
    give(line({ returnedQty: 3 }));
    can(0);
    open();
    await items();
    await openAction('필튜브 핑크 회송');

    await screen.findByText('지금은 회송할 수 있는 수량이 없어요.');
    expect(button('회송', '회송').disabled).toBe(true);
  });

  it('회송 응답을 잃으면 한도가 줄어도 같은 요청만 다시 보내고, 닫았다 열면 새 한도로 시작한다', async () => {
    const send = jest.mocked(inboundClient.return);

    send.mockRejectedValueOnce(new Error('Network Error'));
    open();
    await items();
    await openAction('필튜브 핑크 회송');
    await waitFor(() => expect(button('회송', '회송').disabled).toBe(false));
    await fill('회송 사유 (선택)', '파손');
    can(2);
    await press('회송', '회송');
    await screen.findByText(RESEND_NOTICE);

    expect(field('회송할 수량').value).toBe('3');
    expect(field('회송할 수량').disabled).toBe(true);
    expect(field('회송 사유 (선택)').value).toBe('파손');
    expect(field('회송 사유 (선택)').disabled).toBe(true);

    send.mockRejectedValueOnce(new Error('Network Error'));
    await press('회송', '회송');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(2));
    expect(send.mock.calls[1]).toEqual(send.mock.calls[0]);
    await waitFor(() => expect(button('회송', '닫기').disabled).toBe(false));

    let answer: () => void = () => undefined;

    await press('회송', '닫기');
    expect(toast.error).toHaveBeenLastCalledWith(UNSURE_CLOSED);
    await waitFor(() => expect(client.isFetching()).toBe(0));
    lineState.mockReturnValueOnce(
      new Promise((resolve) => {
        answer = () => resolve(lineStateOf({ returnableQty: 2 }));
      })
    );
    await openAction('필튜브 핑크 회송');
    expect(button('회송', '회송').disabled).toBe(true);
    await act(async () => answer());
    await screen.findByText('2개까지 회송할 수 있어요.');
    expect(screen.queryByText(RESEND_NOTICE)).toBeNull();
    expect(field('회송할 수량').value).toBe('2');
    expect(field('회송할 수량').disabled).toBe(false);
    expect(field('회송 사유 (선택)').value).toBe('');

    await fill('회송 사유 (선택)', '파손');
    await press('회송', '회송');
    await waitFor(() => expect(send).toHaveBeenCalledTimes(3));
    expect(send.mock.calls[2][0]).toMatchObject({
      quantity: 2,
      expectedWarehouseId: W,
    });
    expect(send.mock.calls[2][0].idempotencyKey).not.toBe(
      send.mock.calls[0][0].idempotencyKey
    );
  });

  it('Enter 로 회송한다', async () => {
    open();
    await items();
    await openAction('필튜브 핑크 회송');
    await waitFor(() =>
      expect(document.activeElement).toBe(field('회송할 수량'))
    );
    await waitFor(() => expect(button('회송', '회송').disabled).toBe(false));
    await userEvent.keyboard('2{Enter}');

    await waitFor(() => expect(inboundClient.return).toHaveBeenCalled());
    expect(jest.mocked(inboundClient.return).mock.calls[0][0].quantity).toBe(2);
  });

  it('일부를 선반에 넣었어도 남은 수량을 회송하고 취소할 수 있다', async () => {
    give(
      line({ quantity: 10, putawayFromOriginQty: 2, isStagingOrigin: true })
    );
    can(8);
    open();
    await items();
    await openAction('필튜브 핑크 회송');
    await screen.findByText('아직 선반에 안 넣은 8개까지 회송할 수 있어요.');
    expect(field('회송할 수량').value).toBe('8');
    await press('회송', '닫기');

    await openAction('필튜브 핑크 취소');
    expect(lineState).toHaveBeenLastCalledWith('l-1', W);
    await fill('취소할 수량', '5');
    screen.getByText('재고에서 5개가 빠져요.');
    await press('입고 취소', '입고 취소');

    await waitFor(() => expect(toast.success).toHaveBeenCalled());
    expect(jest.mocked(inboundClient.cancel).mock.calls[0][0]).toMatchObject({
      lineId: 'l-1',
      quantity: 5,
      expectedWarehouseId: W,
    });
  });

  it('주문이 잡은 수량은 빼고 주문번호와 할 일을 말한다', async () => {
    can(1, [{ orderNo: 'A-1', quantity: 2 }]);
    open();
    await items();
    await openAction('필튜브 핑크 취소');

    await screen.findByText(
      '작업 중인 주문 A-1(2개)이 잡고 있는 수량은 뺐어요. 그 주문의 송장을 취소하면 더 취소할 수 있어요.'
    );
    expect(field('취소할 수량').value).toBe('1');
    await fill('취소할 수량', '2');
    expect(button('입고 취소', '입고 취소').disabled).toBe(true);
  });

  it('수량을 못 읽으면 알리고 누를 수 없다', async () => {
    lineState.mockRejectedValue(new Error('Network Error'));
    open();
    await items();
    await openAction('필튜브 핑크 취소');

    await screen.findByText('취소할 수 있는 수량을 불러오지 못했어요');
    expect(button('입고 취소', '입고 취소').disabled).toBe(true);
  });

  it('일부만 취소한 줄에도 메모를 저장한다', async () => {
    give(line({ canceledQty: 1, pendingQty: 2 }));
    open();
    await items();
    await openAction('필튜브 핑크 메모');
    await fill(MEMO, '두 개만 남음');
    await press('메모 수정', '저장');

    await waitFor(() =>
      expect(inboundClient.lines.memo).toHaveBeenCalledWith('l-1', {
        memo: '두 개만 남음',
      })
    );
  });

  it('손대지 않은 메모 창은 다시 읽은 메모를 보인다', async () => {
    open();
    await items();
    await openAction('필튜브 블루 메모');
    expect(field(MEMO).value).toBe('상자 찌그러짐');

    give(line(), { ...blue, memo: '다른 사람 메모' });
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await waitFor(() => expect(field(MEMO).value).toBe('다른 사람 메모'));
  });

  it('쓰던 메모는 다시 읽어도 남고 취소된 줄이 되면 저장이 꺼진다', async () => {
    open();
    await items();
    await openAction('필튜브 핑크 메모');
    await fill(MEMO, '쓰는 중');
    give(line({ memo: '다른 사람 메모' }), blue);
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));
    await screen.findByText('메모: 다른 사람 메모');

    expect(field(MEMO).value).toBe('쓰는 중');
    expect(button('메모 수정', '저장').disabled).toBe(false);

    give(line({ canceledQty: 3, pendingQty: 0 }), blue);
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await screen.findByText('취소한 입고라 메모를 저장할 수 없어요');
    expect(field(MEMO).value).toBe('쓰는 중');
    expect(button('메모 수정', '저장').disabled).toBe(true);
  });

  it.each([
    ['회송', '회송', '회송', '닫기', () => inboundClient.return],
    ['취소', '입고 취소', '입고 취소', '닫기', () => inboundClient.cancel],
    ['메모', '메모 수정', '저장', '취소', () => inboundClient.lines.memo],
  ])(
    '%s 처리 중에는 창이 닫히지 않는다',
    async (action, title, submit, dismiss, api) => {
      let finish: () => void = () => undefined;

      jest
        .mocked<(...args: never[]) => Promise<unknown>>(api())
        .mockImplementationOnce(
          () =>
            new Promise((resolve) => {
              finish = () => resolve({ success: true });
            })
        );
      open();
      await items();
      await openAction(`필튜브 핑크 ${action}`);
      await press(title, submit);
      await waitFor(() =>
        expect(button(title, '처리 중…', '저장 중…').disabled).toBe(true)
      );

      await userEvent.keyboard('{Escape}');
      await press(title, 'Close');
      await userEvent.click(overlay());
      expect(button(title, dismiss).disabled).toBe(true);
      screen.getByRole('dialog', { name: title });
      expect(onClose).not.toHaveBeenCalled();

      await act(async () => finish());
      await waitFor(() =>
        expect(screen.queryByRole('dialog', { name: title })).toBeNull()
      );
    }
  );

  it('다시 열면 새로 읽고 다 읽을 때까지 옛 값으로 누를 수 없다', async () => {
    let finish: (value: InboundReceiptsResponse) => void = () => undefined;

    open();
    await items();
    cleanup();
    receipts.mockReturnValueOnce(
      new Promise((resolve) => {
        finish = resolve;
      })
    );
    show();

    const [first] = await items();

    expect(receipts).toHaveBeenCalledTimes(2);
    expect(workLogs).toHaveBeenCalledTimes(2);

    for (const name of ['회송', '취소', '메모']) {
      await openAction(`필튜브 핑크 ${name}`);
    }

    expect(screen.getAllByRole('dialog')).toHaveLength(1);
    expect(
      within(first)
        .getAllByRole('button')
        .map((item) => item.getAttribute('aria-disabled'))
    ).toEqual(['true', 'true', 'true']);

    await act(async () =>
      finish({ total: 1, items: [receipt([line({ quantity: 7 })])] })
    );
    await screen.findByText('7개 · Z-02-09 선반에 넣음');
    await openAction('필튜브 핑크 회송');
    await screen.findByRole('dialog', { name: '회송' });
  });

  it('다 읽기 전에 닫고 바로 다시 열면 앞 요청을 버리고 새로 읽는다', async () => {
    const finish: Array<(value: InboundReceiptsResponse) => void> = [];
    const page = (quantity: number) => ({
      total: 1,
      items: [receipt([line({ quantity })])],
    });

    open();
    await items();
    cleanup();
    receipts.mockImplementation(
      () => new Promise((resolve) => finish.push(resolve))
    );
    workLogs.mockImplementation(() => new Promise(() => undefined));
    show();
    await items();
    cleanup();

    expect(receipts.mock.calls[1][1]?.aborted).toBe(true);
    expect(workLogs.mock.calls[1][1]?.aborted).toBe(true);

    show();
    await items();
    expect(receipts).toHaveBeenCalledTimes(3);
    expect(workLogs).toHaveBeenCalledTimes(3);

    await act(async () => finish[0](page(5)));
    await openAction('필튜브 핑크 회송');
    expect(screen.queryByRole('dialog', { name: '회송' })).toBeNull();
    expect(screen.queryByText(/^5개/)).toBeNull();

    await act(async () => finish[1](page(7)));
    await screen.findByText('7개 · Z-02-09 선반에 넣음');
    await openAction('필튜브 핑크 회송');
    await screen.findByRole('dialog', { name: '회송' });
  });

  it.each([
    ['회송', '회송', '회송'],
    ['취소', '입고 취소', '입고 취소'],
    ['메모', '메모 수정', '저장'],
  ])(
    '%s 창은 뒤에서 다시 읽는 동안 남고 그동안만 꺼진다',
    async (action, title, submit) => {
      let finish: () => void = () => undefined;

      open();
      await items();
      await openAction(`필튜브 핑크 ${action}`);

      if (action === '메모') await fill(MEMO, '쓰는 중');
      if (action === '회송') await fill('회송할 수량', '2');

      receipts.mockReturnValueOnce(
        new Promise((resolve) => {
          finish = () => resolve({ total: 1, items: [receipt([line()])] });
        })
      );
      act(() => {
        void client.invalidateQueries({ queryKey: ['inbounds'] });
      });

      await waitFor(() => expect(button(title, submit).disabled).toBe(true));

      if (action === '메모') expect(field(MEMO).value).toBe('쓰는 중');
      if (action === '회송') expect(field('회송할 수량').value).toBe('2');

      await act(async () => finish());
      await waitFor(() => expect(button(title, submit).disabled).toBe(false));

      if (action === '메모') expect(field(MEMO).value).toBe('쓰는 중');
      if (action === '회송') expect(field('회송할 수량').value).toBe('2');
    }
  );

  it('다시 읽지 못하면 옛 값으로 누를 수 없다', async () => {
    open();
    await items();
    receipts.mockRejectedValueOnce(new Error('Network Error'));
    await act(() => client.invalidateQueries({ queryKey: ['inbounds'] }));

    await screen.findByText('입고 기록을 불러오지 못했어요');
    await openAction('필튜브 핑크 회송');
    expect(screen.queryByRole('dialog', { name: '회송' })).toBeNull();
  });

  it('닫기를 누르면 알린다', async () => {
    open();
    await items();
    await userEvent.keyboard('{Escape}');

    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
