import { useState } from 'react';
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { describe, expect, it, vi } from 'vitest';
import { SessionProvider } from '../../app/session-context';
import {
  ApiError,
  NetworkError,
  type ApiClient,
} from '../../core/data/httpClient';
import {
  createTestWorkRuntime,
  receiptFixture,
  TestWorkProvider,
} from './__fixtures__/workRuntime';
import {
  CancelReceiptDialog,
  type CancelReceiptTarget,
} from './CancelReceiptDialog';
import type { ReceiptLineState } from './receiptState';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
};

interface Sent {
  path: string;
  body?: unknown;
  bodyJson?: string;
  idempotencyKey?: string;
}

const partial: Partial<ReceiptLineState> = {
  quantity: 10,
  putawayFromOriginQty: 2,
  pendingQty: 8,
  cancelableQty: 8,
};

const held = (missingQty: number, orderNo: string | null = '1234') => ({
  orderCount: 0,
  quantity: 0,
  missingQty,
  heldBy: [{ orderNo, quantity: missingQty }],
});

function open(
  opts: {
    target?: Partial<CancelReceiptTarget>;
    /** 상태 조회를 차례로 소비한다(마지막 항목 반복) */
    states?: Array<Partial<ReceiptLineState>>;
    reply?: (sent: Sent) => unknown;
  } = {}
) {
  const sent: Sent[] = [];
  const states = opts.states ?? [partial];
  const source = states[0].source ?? 'direct';
  let reads = 0;
  const api: ApiClient = {
    request: (async (o: Sent) => {
      if (o.path.startsWith('/inbound/lines/'))
        return receiptFixture(states[Math.min(reads++, states.length - 1)]);

      sent.push(o);

      if (opts.reply) return opts.reply(o);

      return source === 'purchase_order'
        ? {
            receiptLineId: 'ln-1',
            poId: 'po',
            skuId: 's1',
            quantity: (o.body as { quantity: number }).quantity,
          }
        : { success: true };
    }) as unknown as ApiClient['request'],
  };
  const onClose = vi.fn();
  const onFinished = vi.fn();

  function Host() {
    const [on, setOn] = useState(false);

    return (
      <>
        <button type="button" onClick={() => setOn(true)}>
          열기
        </button>
        {on && (
          <CancelReceiptDialog
            target={{
              lineId: 'ln-1',
              source,
              skuName: '5ml 블랙',
              groupName: '속눈썹 글루',
              ...opts.target,
            }}
            warehouseId="w-1"
            onClose={() => {
              onClose();
              setOn(false);
            }}
            onFinished={(outcome) => {
              onFinished(outcome);
              setOn(false);
            }}
          />
        )}
      </>
    );
  }

  render(
    <SessionProvider session={session}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TestWorkProvider runtime={createTestWorkRuntime(api)}>
          <Host />
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  const opener = screen.getByRole('button', { name: '열기' });
  opener.focus();
  fireEvent.click(opener);

  return { sent, onClose, onFinished, opener, reads: () => reads };
}

const box = () => screen.findByLabelText<HTMLInputElement>('취소할 수량');
const submit = () => screen.getByRole('button', { name: '취소하기' });
const ready = async () => {
  const input = await box();
  await waitFor(() => expect(submit()).toBeEnabled());

  return input;
};
const write = (input: HTMLInputElement, value: string) =>
  fireEvent.change(input, { target: { value } });

describe('입고 취소 창', () => {
  it('취소할 수 있는 수량을 미리 넣고 한도와 뺀 수량을 보인다', async () => {
    open();
    const input = await ready();
    const dialog = screen.getByRole('dialog', { name: '입고 취소' });

    expect(input).toHaveValue('8');
    expect(input).toHaveFocus();
    expect(input).toHaveAccessibleDescription(
      '최대 8개 (선반에 넣은 2개 제외)'
    );
    expect(dialog).toHaveTextContent('상품명속눈썹 글루 5ml 블랙');
    expect(dialog).toHaveTextContent('입고 수량10개');
    expect(dialog.closest('.stock-app')).not.toBeNull();
    expect(
      within(dialog)
        .getAllByRole('button')
        .map((button) => button.textContent)
    ).toEqual(['닫기', '취소하기']);
  });

  it('이미 취소한 수량은 입고 수량에서 빼고, 회송하거나 주문이 잡은 수량은 한도에서 뺀다', async () => {
    open({
      states: [
        {
          quantity: 20,
          canceledQty: 3,
          putawayFromOriginQty: 2,
          returnedQty: 1,
          pendingQty: 14,
          cancelableQty: 9,
          cancelReservations: held(5),
        },
      ],
    });

    expect(await ready()).toHaveAccessibleDescription(
      '최대 9개 (선반에 넣은 2개, 회송한 1개, 주문에 쓸 5개 제외)'
    );
    expect(screen.getByRole('dialog')).toHaveTextContent('입고 수량17개');
  });

  it.each(['9', '0', '', '1.5', '-1', '세개'])(
    '수량이 %j 이면 취소할 수 없다',
    async (value) => {
      const { sent } = open();
      const input = await ready();

      write(input, value);

      expect(submit()).toBeDisabled();
      expect(input).toHaveAttribute('aria-invalid', 'true');
      fireEvent.click(submit());
      expect(sent).toHaveLength(0);
    }
  );

  it.each([
    ['direct', '/inbound/cancel'],
    ['purchase_order', '/purchase-orders/receipt-lines/ln-1/cancel'],
  ] as const)('적은 수량만 취소한다. 입고 구분 %s', async (source, path) => {
    const { sent, onFinished } = open({ states: [{ ...partial, source }] });

    write(await ready(), '3');
    fireEvent.click(submit());

    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith({
        ok: true,
        detail: '속눈썹 글루 3개',
      })
    );
    expect(sent).toHaveLength(1);
    expect(sent[0]).toMatchObject({ path, body: { quantity: 3 } });
  });

  it('발주 입고면 취소한 수량이 미입고로 돌아간다고 알린다', async () => {
    open({ states: [{ ...partial, source: 'purchase_order' }] });
    await ready();

    expect(
      screen.getByText('취소한 수량은 발주에서 미입고로 돌아가요')
    ).toBeInTheDocument();
  });

  it('Enter 로는 취소하지 않는다', async () => {
    const { sent } = open();
    const input = await ready();

    await userEvent.type(input, '{Enter}');
    submit().focus();
    await userEvent.keyboard('{Enter}');

    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(sent).toHaveLength(0);
  });

  it('두 번 눌러도 한 번만 보낸다', async () => {
    const { sent, onFinished } = open();
    await ready();

    await userEvent.dblClick(submit());

    await waitFor(() => expect(onFinished).toHaveBeenCalledTimes(1));
    expect(sent).toHaveLength(1);
  });

  it('Esc 로 닫으면 열었던 단추로 돌아간다', async () => {
    const { onClose, opener } = open();
    await ready();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
    await waitFor(() => expect(opener).toHaveFocus());
  });

  it.each([
    ['구분을 미리 알 때', { source: 'inbound_shipment' }],
    ['구분을 모르고 열 때', { source: undefined }],
  ] as const)(
    '상자로 받은 입고는 이유와 닫기만 보인다. %s',
    async (_name, target) => {
      open({
        target,
        states: [{ ...partial, source: 'inbound_shipment' }],
      });

      expect(
        await screen.findByText('상자로 받은 입고라 상자째 취소해야 해요.')
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('취소할 수량')).toBeNull();
      expect(screen.getAllByRole('button', { name: /닫기|취소하기/ })).toEqual([
        screen.getByRole('button', { name: '닫기' }),
      ]);
    }
  );

  it.each([
    [
      '모두 적치함',
      { putawayFromOriginQty: 10, pendingQty: 0, cancelableQty: 0 },
      'ALREADY_PUTAWAY',
      '모두 선반에 넣어서 취소할 수 없어요. 적치를 먼저 취소해 주세요.',
    ],
    [
      '옛 서버에서 일부만 적치함',
      { putawayFromOriginQty: 2, pendingQty: 8 },
      'ALREADY_PUTAWAY',
      '이미 2개를 선반에 넣어서 취소할 수 없어요. 적치를 먼저 취소해 주세요.',
    ],
    [
      '다른 기기에서 취소함',
      { canceledQty: 10, pendingQty: 0, cancelableQty: 0 },
      'CANCELED',
      '이미 취소된 입고예요.',
    ],
  ] as const)(
    '취소할 수 없으면 할 일을 말한다. %s',
    async (_name, state, cancelBlockReason, text) => {
      open({ states: [{ ...state, canCancel: false, cancelBlockReason }] });

      expect(await screen.findByText(text)).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: '취소하기' })).toBeNull();
    }
  );

  it.each([
    ['새 서버', { cancelableQty: 0 }],
    ['옛 서버', {}],
  ])(
    '주문이 잡아 취소할 수 없으면 주문번호와 할 일을 보이고, 풀리면 이어서 취소한다. %s',
    async (_name, state) => {
      open({
        states: [
          { ...state, cancelReservations: held(10) },
          { cancelableQty: 10 },
        ],
      });

      expect(await screen.findByText('주문 1234 · 10개')).toBeInTheDocument();
      expect(screen.getByRole('dialog')).toHaveTextContent(
        '송장을 취소하고 출고 배치에서 빼 달라고'
      );
      expect(screen.queryByRole('button', { name: '취소하기' })).toBeNull();

      fireEvent.click(screen.getByRole('button', { name: '다시 확인' }));

      expect(await ready()).toHaveValue('10');
      expect(screen.queryByText('주문 1234 · 10개')).toBeNull();
    }
  );

  it('누르는 사이 취소할 수 있는 수량이 적은 수량보다 줄면 보내지 않고 알린다', async () => {
    const { sent, onFinished } = open({
      states: [
        partial,
        { ...partial, putawayFromOriginQty: 5, cancelableQty: 5 },
      ],
    });
    const input = await ready();

    fireEvent.click(submit());

    expect(
      await screen.findByText(
        '그사이 취소할 수 있는 수량이 바뀌었어요. 수량을 확인해 주세요.'
      )
    ).toBeInTheDocument();
    expect(input).toHaveValue('8');
    expect(input).toHaveAccessibleDescription(
      '최대 5개 (선반에 넣은 5개 제외)'
    );
    expect(submit()).toBeDisabled();
    expect(sent).toHaveLength(0);

    write(input, '5');
    expect(screen.queryByText(/그사이 취소할 수 있는/)).toBeNull();
    fireEvent.click(submit());

    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({ body: { quantity: 5 } });
  });

  it('응답을 못 받으면 수량을 잠그고 같은 요청을 같은 키로만 다시 보낸다', async () => {
    let online = false;
    const { sent, onClose, onFinished } = open({
      reply: () => {
        if (!online) throw new NetworkError('offline');

        return { success: true };
      },
    });
    const input = await ready();

    write(input, '3');
    fireEvent.click(submit());
    await waitFor(() => expect(sent).toHaveLength(4));

    expect(input).toBeDisabled();
    expect(input).toHaveValue('3');
    expect(submit()).toBeDisabled();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(onClose).not.toHaveBeenCalled();
    expect(onFinished).not.toHaveBeenCalled();

    online = true;
    fireEvent.click(
      await screen.findByRole('button', { name: '처리 내역 확인' })
    );

    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith({
        ok: true,
        detail: '속눈썹 글루 3개',
      })
    );
    expect(new Set(sent.map((each) => each.idempotencyKey)).size).toBe(1);
    expect(new Set(sent.map((each) => each.bodyJson)).size).toBe(1);
  });

  it('서버가 남은 수량을 알려 주며 거절하면 그 말을 그대로 전한다', async () => {
    const { onFinished } = open({
      reply: () => {
        throw new ApiError(
          'x',
          400,
          'BAD_REQUEST',
          undefined,
          undefined,
          undefined,
          '취소할 수 있는 수량은 5개예요'
        );
      },
    });
    await ready();
    fireEvent.click(submit());

    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith({
        ok: false,
        notice: '취소할 수 있는 수량은 5개예요',
      })
    );
  });

  it('취소 가능 수량을 안 보내는 옛 서버에서는 전체 수량만 보낸다', async () => {
    const { sent, onFinished } = open({
      states: [{ source: 'purchase_order' }],
    });
    const input = await ready();

    expect(input).toHaveValue('10');
    expect(input).toBeDisabled();
    expect(input).toHaveAccessibleDescription(
      '지금은 10개 모두만 취소할 수 있어요'
    );

    fireEvent.click(submit());

    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(sent[0]).toMatchObject({ body: { quantity: 10 } });
  });

  it('상태를 못 읽으면 다시 확인할 수 있다', async () => {
    open({ states: [{ lineId: 'other' }, partial] });

    fireEvent.click(await screen.findByRole('button', { name: '다시 확인' }));

    expect(await ready()).toHaveValue('8');
  });
});
