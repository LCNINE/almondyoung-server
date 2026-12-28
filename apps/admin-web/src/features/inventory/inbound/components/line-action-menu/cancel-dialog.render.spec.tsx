/**
 * @jest-environment jsdom
 */
import { randomUUID } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { inboundClient } from '@/lib/api/domains/inventory/inbound.client';
import { purchaseOrdersClient } from '@/lib/api/domains/inventory/purchase-orders.client';
import type { InboundReceiptLineDto } from '@/lib/types/dto/inventory';
import { INBOUND_SHIPMENT_CANCEL_NOTICE } from '../../lib/receipt-line-cancel';
import { CancelDialog } from './cancel-dialog';

jest.mock('@/lib/api/domains/inventory/inbound.client', () => ({
  inboundClient: { cancel: jest.fn() },
}));

jest.mock('@/lib/api/domains/inventory/purchase-orders.client', () => ({
  purchaseOrdersClient: { cancelReceiptLine: jest.fn() },
}));

jest.mock('sonner', () => ({
  toast: { error: jest.fn(), success: jest.fn() },
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const line = (
  over: Partial<InboundReceiptLineDto> = {}
): InboundReceiptLineDto => ({
  id: 'l-1',
  receiptId: 'r-1',
  skuId: 'sku-1',
  quantity: 3,
  originLocationId: 'loc-1',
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

const onOpenChange = jest.fn();
let client: QueryClient;

let invalidate: jest.SpyInstance;

const invalidated = () =>
  invalidate.mock.calls.map(([filters]) => filters?.queryKey);

function open(target: InboundReceiptLineDto, max = target.quantity) {
  client = new QueryClient();
  invalidate = jest.spyOn(client, 'invalidateQueries');

  render(
    <QueryClientProvider client={client}>
      <CancelDialog
        line={target}
        limit={{ max, onShelf: false, heldBy: [] }}
        open
        onOpenChange={onOpenChange}
      />
    </QueryClientProvider>
  );

  return screen.getByRole('dialog', { name: '입고 취소' });
}

const submit = () =>
  screen.getByRole<HTMLButtonElement>('button', { name: '입고 취소' });

const quantity = () => screen.getByLabelText<HTMLInputElement>('취소할 수량');

beforeEach(() => jest.clearAllMocks());

afterEach(() => {
  cleanup();
  client.clear();
});

describe('입고 취소 창', () => {
  it('취소할 수 있는 수량을 채워 두고 재고에서 빠지는 수량을 말한다', async () => {
    open(line());

    screen.getByText('필튜브 핑크');
    screen.getByText('아직 선반에 안 넣은 3개까지 취소할 수 있어요.');
    expect(quantity().value).toBe('3');
    screen.getByText('재고에서 3개가 빠져요.');
    screen.getByRole('button', { name: '닫기' });

    await userEvent.click(submit());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(jest.mocked(inboundClient.cancel).mock.calls[0][0]).toMatchObject({
      lineId: 'l-1',
      quantity: 3,
    });
    expect(invalidated()).toContainEqual(['stocks']);
  });

  it('일부만 적어 취소하고, 넘거나 0 이면 누를 수 없다', async () => {
    open(line({ quantity: 10, putawayFromOriginQty: 2 }), 8);
    expect(quantity().value).toBe('8');

    for (const value of ['9', '0', '1.5']) {
      await userEvent.clear(quantity());
      await userEvent.type(quantity(), value);
      expect(submit().disabled).toBe(true);
    }

    await userEvent.clear(quantity());
    await userEvent.type(quantity(), '5');
    screen.getByText('재고에서 5개가 빠져요.');
    await userEvent.click(submit());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(jest.mocked(inboundClient.cancel).mock.calls[0][0].quantity).toBe(5);
  });

  it('응답을 못 받고 다시 누르면 같은 수량을 같은 키로 보낸다', async () => {
    const cancel = jest.mocked(inboundClient.cancel);

    cancel.mockRejectedValueOnce(new Error('Network Error'));
    open(line());
    await userEvent.click(submit());
    await waitFor(() => expect(toast.error).toHaveBeenCalled());
    await userEvent.click(submit());
    await waitFor(() => expect(cancel).toHaveBeenCalledTimes(2));

    expect(cancel.mock.calls[1]).toEqual(cancel.mock.calls[0]);
  });

  it('발주 입고면 재고와 발주에서 줄어든다고 말하고 발주 수령 취소로 보낸다', async () => {
    const dialog = open(line({ source: 'purchase_order' }));

    screen.getByText('재고와 발주에서 받은 수량이 각각 3개 줄어들어요.');
    expect(dialog.textContent).not.toContain('발주 입고입니다');

    await userEvent.click(submit());

    await waitFor(() => expect(onOpenChange).toHaveBeenCalledWith(false));
    expect(
      jest.mocked(purchaseOrdersClient.cancelReceiptLine).mock.calls[0][0]
    ).toMatchObject({ receiptLineId: 'l-1', quantity: 3 });
    expect(inboundClient.cancel).not.toHaveBeenCalled();
    expect(invalidated()).toContainEqual(['stocks']);
  });

  it.each([
    ['direct', () => jest.mocked(inboundClient.cancel)],
    [
      'purchase_order',
      () => jest.mocked(purchaseOrdersClient.cancelReceiptLine),
    ],
  ] as const)(
    '%s 취소가 오류로 끝나도 상세와 두 목록을 다시 읽는다',
    async (source, api) => {
      api().mockRejectedValueOnce(new Error('Network Error'));
      open(line({ source }));
      await userEvent.click(submit());

      await waitFor(() => expect(toast.error).toHaveBeenCalled());
      expect(onOpenChange).not.toHaveBeenCalled();
      expect(invalidated()).toContainEqual(['inbounds']);
      expect(invalidated()).toContainEqual(['stocks']);
    }
  );

  it('모두 적치했으면 이유를 말하고 입고 취소를 끈다', () => {
    const dialog = open(
      line({
        putawayFromOriginQty: 3,
        canCancel: false,
        cancelBlockReason: 'PUTAWAY_EXISTS',
      }),
      0
    );

    screen.getByText('이미 3개를 적치해서 취소할 수 없어요');
    screen.getByText(
      '오늘 적치한 것은 물류앱에서 적치를 취소한 뒤 입고를 취소할 수 있어요'
    );
    expect(dialog.textContent).not.toContain('빠져요');
    expect(submit().disabled).toBe(true);
  });

  it('회송한 수량만 있으면 회송만 말한다', () => {
    open(line({ returnedQty: 3 }), 0);

    screen.getByText('이미 3개를 회송해서 취소할 수 없어요');
    expect(submit().disabled).toBe(true);
  });

  it('적치와 회송이 다 있으면 둘 다 말한다', () => {
    open(line({ putawayFromOriginQty: 2, returnedQty: 1 }), 0);

    screen.getByText('이미 2개를 적치하고 1개를 회송해서 취소할 수 없어요');
    expect(submit().disabled).toBe(true);
  });

  it('선적 입고는 물류 앱 안내를 보이고 입고 취소를 끈다', () => {
    const dialog = open(line({ source: 'inbound_shipment' }));

    screen.getByText(INBOUND_SHIPMENT_CANCEL_NOTICE);
    expect(dialog.textContent).not.toContain('빠져요');
    expect(submit().disabled).toBe(true);
  });

  it('서버가 취소할 수 없다고 하면 이유를 말하고 입고 취소를 끈다', () => {
    const dialog = open(
      line({
        canCancel: false,
        cancelBlockReason: 'INSUFFICIENT_ORIGIN_STOCK',
      }),
      0
    );

    screen.getByText('받은 자리에 재고가 모자라 취소할 수 없어요');
    expect(dialog.textContent).not.toContain('빠져요');
    expect(submit().disabled).toBe(true);
  });
});
