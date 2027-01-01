import { useState } from 'react';
import {
  act,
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
  ConflictError,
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
import type { WorkPermissions } from '../../core/operations/OperationContext';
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
    /** 상태 조회가 이 오류로 실패한다 */
    readError?: Error;
    permissions?: WorkPermissions;
  } = {}
) {
  const sent: Sent[] = [];
  const states = opts.states ?? [partial];
  const source = states[0].source ?? 'direct';
  let reads = 0;
  const api: ApiClient = {
    request: (async (o: Sent) => {
      if (o.path.startsWith('/inbound/lines/') && opts.readError)
        throw opts.readError;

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
  const storeName = crypto.randomUUID();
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

  const { unmount } = render(
    <SessionProvider session={session}>
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <TestWorkProvider
          runtime={createTestWorkRuntime(api, storeName, opts.permissions)}
        >
          <Host />
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );

  const opener = screen.getByRole('button', { name: '열기' });
  opener.focus();
  fireEvent.click(opener);

  /** 앱을 껐다 켜고 남은 작업을 다시 맞춘다 */
  const restart = async () => {
    unmount();
    const { runner, store } = createTestWorkRuntime(api, storeName);
    await runner.restore();
    await runner.retryPending();

    return store.pending('fixture');
  };

  return { sent, onClose, onFinished, opener, restart };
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
    expect(sent[0]).toMatchObject({
      path,
      body: { quantity: 3, expectedWarehouseId: 'w-1' },
    });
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
      '나눠서 적치하고 회송함',
      {
        putawayFromOriginQty: 2,
        returnedQty: 8,
        pendingQty: 0,
        cancelableQty: 0,
      },
      'ALREADY_PUTAWAY',
      '이미 2개를 선반에 넣고 8개를 회송해서 취소할 수 없어요. 적치를 먼저 취소해 주세요.',
    ],
    [
      '일부 취소하고 나머지를 적치함',
      {
        putawayFromOriginQty: 7,
        canceledQty: 3,
        pendingQty: 0,
        cancelableQty: 0,
      },
      'ALREADY_PUTAWAY',
      '이미 7개를 선반에 넣어서 취소할 수 없어요. 적치를 먼저 취소해 주세요.',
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

  it.each(['direct', 'purchase_order'] as const)(
    '응답을 못 받은 채 앱을 다시 켜도 같은 본문과 키로 복구한다. 입고 구분 %s',
    async (source) => {
      let online = false;
      const { sent, restart } = open({
        states: [{ ...partial, source }],
        reply: () => {
          if (!online) throw new NetworkError('offline');

          return source === 'direct'
            ? { success: true }
            : { receiptLineId: 'ln-1', poId: 'po', skuId: 's1', quantity: 3 };
        },
      });

      write(await ready(), '3');
      fireEvent.click(submit());
      await waitFor(() => expect(sent).toHaveLength(4));
      await screen.findByRole('button', { name: '처리 내역 확인' });
      expect(fireEvent.keyDown(document.body, { key: 'Tab' })).toBe(true);

      online = true;
      let left: unknown[] = [null];
      await act(async () => {
        left = await restart();
      });

      expect(left).toEqual([]);
      expect(sent).toHaveLength(5);
      expect(sent[4].body).toMatchObject({ quantity: 3 });
      expect(new Set(sent.map((each) => each.path)).size).toBe(1);
      expect(new Set(sent.map((each) => each.idempotencyKey)).size).toBe(1);
      expect(new Set(sent.map((each) => each.bodyJson)).size).toBe(1);
    }
  );

  it('서버가 다른 수량을 취소했다고 답하면 성공이라 하지 않고 확인하게 한다', async () => {
    const { onFinished } = open({
      states: [{ ...partial, source: 'purchase_order' }],
      reply: () => ({
        receiptLineId: 'ln-1',
        poId: 'po',
        skuId: 's1',
        quantity: 10,
      }),
    });

    write(await ready(), '3');
    fireEvent.click(submit());

    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith({
        ok: false,
        notice:
          '3개를 취소하려 했는데 10개가 취소됐어요. 입고 수량을 확인해 주세요',
      })
    );
  });

  const waiting = (orderCount: number, quantity: number) => ({
    cancelReservations: { orderCount, quantity, missingQty: 0, heldBy: [] },
  });

  it('다시 재고를 기다리게 되는 주문을 알리고, 일부만 취소하면 최대라고 말한다', async () => {
    open({ states: [{ ...partial, ...waiting(2, 3) }] });
    const input = await ready();

    expect(
      screen.getByText('이 재고를 잡아 둔 주문 2건(3개)은 다시 재고를 기다려요')
    ).toBeInTheDocument();

    write(input, '3');

    expect(
      screen.getByText(
        '이 재고를 잡아 둔 주문 최대 2건(3개)은 다시 재고를 기다려요'
      )
    ).toBeInTheDocument();
  });

  it('작업 중인 주문이 일부를 잡고 있으면 한도까지 취소해도 최대라고 말한다', async () => {
    open({
      states: [
        {
          ...partial,
          cancelableQty: 5,
          cancelReservations: { ...held(3), orderCount: 2, quantity: 4 },
        },
      ],
    });
    await ready();

    expect(screen.getByText(/주문 최대 2건\(4개\)은/)).toBeInTheDocument();
  });

  it('재고를 잡아 둔 주문이 없으면 안내하지 않는다', async () => {
    open({ states: [{ ...partial, ...waiting(0, 0) }] });
    await ready();

    expect(screen.queryByText(/재고를 기다려요/)).toBeNull();
  });

  it.each([
    ['주문 수', waiting(1, 1), waiting(2, 1)],
    ['수량', waiting(1, 1), waiting(1, 2)],
  ])(
    '누르는 사이 잡은 주문의 %s 가 바뀌면 보내지 않고 다시 확인받는다',
    async (_name, before, after) => {
      const { sent, onFinished } = open({
        states: [
          { ...partial, ...before },
          { ...partial, ...after },
        ],
      });
      await ready();
      fireEvent.click(submit());

      expect(
        await screen.findByText(
          '이 재고를 잡은 주문이 바뀌었어요. 바뀐 내용을 확인하고 다시 눌러 주세요.'
        )
      ).toBeInTheDocument();
      expect(sent).toHaveLength(0);
      const { orderCount, quantity } = after.cancelReservations;
      expect(
        screen.getByText(new RegExp(`${orderCount}건\\(${quantity}개\\)`))
      ).toBeInTheDocument();

      await ready();
      fireEvent.click(submit());

      await waitFor(() => expect(onFinished).toHaveBeenCalled());
      expect(sent).toHaveLength(1);
    }
  );

  it('수량 칸에 바코드가 찍히면 칸을 비우고 다시 적을 때까지 취소하지 못한다', async () => {
    const { sent } = open({
      states: [{ quantity: 500, pendingQty: 500, cancelableQty: 500 }],
    });
    const input = await ready();

    input.focus();
    await userEvent.keyboard('123{Enter}');

    expect(input).toHaveValue('');
    expect(submit()).toBeDisabled();
    expect(
      screen.getByText('수량이 바코드처럼 들어왔어요. 수량을 다시 적어 주세요.')
    ).toBeInTheDocument();

    write(input, '123');
    expect(submit()).toBeEnabled();
    expect(screen.queryByText(/바코드처럼/)).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('손으로 천천히 친 수량은 Enter 를 눌러도 그대로 둔다', async () => {
    open({ states: [{ quantity: 500, pendingQty: 500, cancelableQty: 500 }] });
    const input = await ready();

    await userEvent.type(input, '123{Enter}', {
      delay: 80,
      initialSelectionStart: 0,
      initialSelectionEnd: 3,
    });

    expect(input).toHaveValue('123');
    expect(screen.queryByText(/바코드처럼/)).toBeNull();
  });

  it('Tab 은 수량 칸과 버튼만 돈다', async () => {
    open();
    const input = await ready();
    const close = screen.getByRole('button', { name: '닫기' });

    await userEvent.tab();
    expect(close).toHaveFocus();
    await userEvent.tab();
    expect(submit()).toHaveFocus();
    await userEvent.tab();
    expect(input).toHaveFocus();
    await userEvent.tab({ shift: true });
    expect(submit()).toHaveFocus();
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

  it.each([
    '이 입고는 다른 창고로 옮겨졌어요. 새로 불러온 뒤 다시 해 주세요',
    '입고 수량이나 창고가 바뀌었어요. 새로 불러온 뒤 다시 해 주세요',
  ])(
    '그사이 바뀐 입고라 거절되면 주문 탓을 하지 않는다. %s',
    async (message) => {
      const { onFinished } = open({
        reply: () => {
          throw new ConflictError(message, 'CONFLICT');
        },
      });
      await ready();
      fireEvent.click(submit());

      await waitFor(() =>
        expect(onFinished).toHaveBeenCalledWith({ ok: false, notice: message })
      );
    }
  );

  it('이미 다른 창고로 옮겨진 입고면 권한 대신 옮겨졌다고 말한다', async () => {
    open({
      readError: new ApiError('x', 403, 'RECEIPT_LINE_WAREHOUSE_MISMATCH'),
    });

    expect(
      await screen.findByText(/이 입고는 다른 창고로 옮겨졌어요/)
    ).toBeInTheDocument();
    expect(screen.queryByText(/권한이 없어요/)).toBeNull();
  });

  it('까닭을 모르는 403 이면 옮겨졌다고 하지 않는다', async () => {
    open({ readError: new ApiError('x', 403, 'FORBIDDEN') });

    expect(await screen.findByText(/권한이 없어요/)).toBeInTheDocument();
    expect(screen.queryByText(/옮겨졌어요/)).toBeNull();
  });

  it('조회 권한만 있으면 까닭을 말하고 취소를 보내지 못하게 한다', async () => {
    const { sent } = open({
      permissions: { stockAdjust: true, inboundShipmentOperate: false },
    });

    expect(
      await screen.findByText(
        '입고를 취소할 권한이 없어요. 관리자에게 요청해 주세요.'
      )
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '취소하기' })).toBeNull();
    expect(sent).toHaveLength(0);
  });

  it('업데이트 전에 저장된 취소는 옛 본문 그대로 다시 보낸다', async () => {
    const sent: Sent[] = [];
    const { runner, store } = createTestWorkRuntime({
      request: (async (o: Sent) => {
        sent.push(o);

        return { success: true };
      }) as unknown as ApiClient['request'],
    });
    const bodyJson = JSON.stringify({
      lineId: 'ln-1',
      quantity: 3,
      idempotencyKey: 'old-key',
      contractVersion: 2,
    });
    await store.begin({
      id: 'old-key',
      scope: 'fixture',
      resource: 'receipt:ln-1',
      path: '/inbound/cancel',
      method: 'POST',
      bodyJson,
      createdAt: Date.now(),
    });

    await runner.retryPending();

    expect(sent).toMatchObject([{ bodyJson, idempotencyKey: 'old-key' }]);
    expect(await store.pending('fixture')).toEqual([]);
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
