import {
  createTestWorkRuntime,
  TestWorkProvider,
  receiptFixture,
} from './__fixtures__/workRuntime';
import { describe, it, expect, vi } from 'vitest';
import type { ComponentProps, ReactNode } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../../app/session-context';
import { ScanProvider } from '../../core/hardware/scan/ScanProvider';
import type { ApiClient } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import type { PutawayTarget } from './types';
import type { ReceiptLineState } from './receiptState';
import { PutawaySheet } from './PutawaySheet';
import { scanHid } from '../../core/hardware/scan/__fixtures__/hid';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const TARGET: PutawayTarget = {
  source: 'direct',
  lineId: 'ln-1',
  skuId: 's1',
  skuCode: 'CT-001',
  skuName: '코튼셔츠',
  pendingQty: 50,
  originLocationCode: '입고기본존',
  originLocationId: 'l-origin',
};

const LAST_DEST = {
  id: 'l-prev',
  code: 'A-01-01',
  isActive: true,
  isSystem: false,
} as const;

interface ClientOpts {
  failPutawayOnce?: boolean;
  /** 입고 줄 상태에 덧붙일 값(평소 선반 등) */
  receipt?: Partial<ReceiptLineState>;
  /** POST /inbound/putaway 응답 — 없으면 { success: true } */
  putawayResponse?: unknown;
  /** 입고 줄 상태를 늦게 돌려준다 — 다시 읽는 동안 상태가 비는 순간을 화면에 남긴다 */
  receiptDelayMs?: number;
  beforeReceiptRead?: () => Promise<void> | void;
  /** GET /waiting-orders 응답 — 없으면 기다리는 주문 없음, 'error' 면 실패 */
  waiting?: Array<{ skuId: string; orders: number; qty: number }> | 'error';
  /** GET /ready-shipments 의 상자 줄 — 없으면 없음 */
  ready?: unknown[];
}

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

function makeClient(calls: Call[], opts: ClientOpts = {}): ApiClient {
  let putawayAttempts = 0;
  return {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.startsWith('/locations/warehouses/')) {
        // 검색어는 한글일 수 있어 URLSearchParams 가 percent-encode 한다 — 디코드해서 비교한다.
        const path = decodeURIComponent(o.path);
        if (path.includes('입고기본존')) {
          return {
            items: [
              {
                id: 'l-origin',
                code: '입고기본존',
                displayName: '입고기본존',
                isActive: true,
                isSystem: true,
              },
              {
                id: 'l-dst',
                code: 'B-05-03',
                displayName: 'B-05-03',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 2,
          };
        }
        if (path.includes('B-05')) {
          return {
            items: [
              {
                id: 'l-dst',
                code: 'B-05-03',
                displayName: 'B-05-03',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 1,
          };
        }
        if (path.includes('C-09')) {
          return {
            items: [
              {
                id: 'l-dst2',
                code: 'C-09-01',
                displayName: 'C-09-01',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 1,
          };
        }
        if (path.includes('INB')) {
          return {
            items: [
              {
                id: 'l-origin',
                code: '입고기본존',
                displayName: '입고기본존',
                isActive: true,
                isSystem: true,
              },
              {
                id: 'l-dst',
                code: 'B-05-03',
                displayName: 'B-05-03',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 2,
          };
        }
        // 출발지 하나만 검색되는 검색어 — 결과가 있었는데 출발지 제외로 비는
        // 경우를 재현한다("못 찾음"과 구분해야 하는 케이스).
        if (path.includes('ONLYORIGIN')) {
          return {
            items: [
              {
                id: 'l-origin',
                code: '입고기본존',
                displayName: '입고기본존',
                isActive: true,
                isSystem: true,
              },
            ],
            total: 1,
          };
        }
        if (path.includes('LEGACY')) {
          return {
            items: [
              {
                id: 'l-inactive',
                code: 'LEGACY-INACTIVE',
                displayName: 'LEGACY-INACTIVE',
                isActive: false,
                isSystem: false,
              },
              {
                id: 'l-system',
                code: 'LEGACY-SYSTEM',
                displayName: 'LEGACY-SYSTEM',
                isActive: true,
                isSystem: true,
              },
              { id: 'l-missing', code: 'LEGACY', displayName: 'LEGACY' },
              {
                id: 'l-valid',
                code: 'LEGACY-VALID',
                displayName: 'LEGACY-VALID',
                isActive: true,
                isSystem: false,
              },
            ],
            total: 4,
          };
        }
        if (path.includes('UNSAFEONLY')) {
          return {
            items: [
              {
                id: 'l-inactive',
                code: 'UNSAFEONLY',
                displayName: 'UNSAFEONLY',
                isActive: false,
                isSystem: false,
              },
            ],
            total: 1,
          };
        }
        return { items: [], total: 0 };
      }
      if (o.path.startsWith('/waiting-orders?')) {
        if (opts.waiting === 'error')
          throw new Error('GET /waiting-orders → 500');
        return { items: opts.waiting ?? [] };
      }
      if (o.path.startsWith('/ready-shipments?'))
        return { items: opts.ready ?? [], waitingOnOtherSkus: 0 };
      if (o.path === '/inbound/putaway') {
        putawayAttempts += 1;
        if (opts.failPutawayOnce && putawayAttempts === 1) {
          throw new Error('POST /inbound/putaway → 500');
        }
        return opts.putawayResponse ?? { success: true };
      }
      throw new Error(`GET ${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
}

function renderSheet(
  props: Partial<ComponentProps<typeof PutawaySheet>> = {},
  calls: Call[] = [],
  clientOpts: ClientOpts = {}
) {
  const qc = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const client = makeClient(calls, clientOpts);
  const target = props.target ?? TARGET;
  const receiptResponse = () =>
    new Promise((resolve) =>
      setTimeout(
        () =>
          resolve(
            receiptFixture({
              ...target,
              quantity: target.pendingQty,
              warehouseId: props.warehouseId ?? 'w-1',
              ...clientOpts.receipt,
            })
          ),
        clientOpts.receiptDelayMs ?? 0
      )
    );
  const runtime = createTestWorkRuntime({
    request: (r) => {
      if (!r.path.startsWith('/inbound/lines/')) return client.request(r);

      return (
        clientOpts.beforeReceiptRead
          ? Promise.resolve(clientOpts.beforeReceiptRead()).then(
              receiptResponse
            )
          : receiptResponse()
      ) as never;
    },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={qc}>
        <TestWorkProvider runtime={runtime}>
          <ScanProvider>{children}</ScanProvider>
        </TestWorkProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  const onDone = props.onDone ?? vi.fn();
  const onCancel = props.onCancel ?? vi.fn();
  const view = render(
    <PutawaySheet
      target={props.target ?? TARGET}
      warehouseId={props.warehouseId ?? 'w-1'}
      lastDest={props.lastDest ?? null}
      onDone={onDone}
      onCancel={onCancel}
    />,
    { wrapper }
  );
  return { onDone, onCancel, rerender: view.rerender, unmount: view.unmount };
}

const READY_BOX = {
  shipmentId: 'sh-1',
  status: 'planned',
  orderNos: ['A-1001'],
  recipientMasked: '김*영',
  skuCount: 1,
  totalQty: 2,
  readiness: 'putaway_required',
};

describe('PutawaySheet', () => {
  it('미발송 주문 칸을 그 화면의 입고 줄로 보인다', async () => {
    const calls: Call[] = [];
    renderSheet({}, calls, { ready: [READY_BOX] });

    expect(await screen.findByText('미발송 주문')).toBeInTheDocument();
    expect(screen.getByText('적치하면 나갈 수 있어요')).toBeInTheDocument();
    expect(
      calls.some(
        (c) =>
          c.path.startsWith('/ready-shipments?') &&
          c.path.includes('receiptLineIds=ln-1')
      )
    ).toBe(true);
  });

  it.each([
    ['direct', '지우기', 5],
    ['direct', '전량', 50],
    ['purchase_order', '지우기', 5],
    ['purchase_order', '전량', 50],
  ] as const)(
    '%s 입고에서 %s 클릭 뒤 HID로 대상지만 선택하고 명시적 클릭으로 적치한다',
    async (source, key, quantity) => {
      const calls: Call[] = [];
      const { onDone, onCancel } = renderSheet(
        { target: { ...TARGET, source } },
        calls
      );
      await waitFor(() =>
        expect(
          screen.queryByText('입고 상태를 다시 확인해 주세요.')
        ).not.toBeInTheDocument()
      );
      const control = screen.getByRole('button', { name: key });
      await userEvent.click(control);
      expect(control).toHaveFocus();
      scanHid(control, 'B-05-03');
      const submit = screen.getByRole('button', { name: '적치' });
      await waitFor(() => expect(submit).toBeEnabled());
      expect(
        calls.filter((c) => c.path.startsWith('/locations/'))
      ).toHaveLength(1);
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);

      // Both an ordinary Enter and the scanner terminator must keep actions inert.
      submit.focus();
      await userEvent.keyboard('{Enter}[NumpadEnter]');
      scanHid(submit, 'B-05-03', 'NumpadEnter');
      const cancel = screen.getByRole('button', { name: '나중에' });
      cancel.focus();
      await userEvent.keyboard('{Enter}[NumpadEnter]');
      scanHid(cancel, 'B-05-03');
      expect(onCancel).not.toHaveBeenCalled();
      expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);

      await userEvent.click(submit);
      await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));
      expect(calls.filter((c) => c.method === 'POST')).toEqual([
        expect.objectContaining({
          path: '/inbound/putaway',
          body: expect.objectContaining({ quantity, toLocationId: 'l-dst' }),
        }),
      ]);
    }
  );

  it('대상지 변경 버튼에서 NumpadEnter로 끝나는 HID를 받아 새 위치를 선택한다', async () => {
    const calls: Call[] = [];
    renderSheet({ lastDest: LAST_DEST }, calls);
    await userEvent.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await userEvent.click(screen.getByRole('button', { name: '변경' }));
    // The removed change button releases focus to body; keypad focus stays in the dialog.
    const keypad = screen.getByRole('button', { name: '전량' });
    await userEvent.click(keypad);
    scanHid(keypad, 'C-09-01', 'NumpadEnter');
    await waitFor(() =>
      expect(screen.getByText('C-09-01')).toBeInTheDocument()
    );
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('직접 수량 입력 후 Enter로 입력을 마치고 이어서 위치를 스캔한다', async () => {
    const calls: Call[] = [];
    renderSheet({}, calls);
    const quantity = screen.getByLabelText('적치 수량 직접 입력 (낱개)');
    await userEvent.clear(quantity);
    await userEvent.type(quantity, '12{Enter}');
    expect(quantity).not.toHaveFocus();
    scanHid(document.activeElement as HTMLElement, 'B-05-03');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    expect(quantity).toHaveValue('12');
    expect(calls.filter((c) => c.method === 'POST')).toHaveLength(0);
  });

  it('코드 완전일치 단건이면 대상지를 자동 선택한다', async () => {
    const user = userEvent.setup();
    renderSheet();

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'B-05-03');

    await waitFor(() =>
      expect(screen.getByText('B-05-03')).toBeInTheDocument()
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
  });

  it('직전 대상지 버튼으로 한 번에 고른다', async () => {
    const user = userEvent.setup();
    renderSheet({ lastDest: LAST_DEST });

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );

    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
  });

  it('적치하면 lineId·대상지·수량을 보내고 onDone 을 부른다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    const { onDone } = renderSheet({ lastDest: LAST_DEST }, calls);

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    await waitFor(() =>
      expect(onDone).toHaveBeenCalledWith(LAST_DEST, 50, false)
    );
    const putaway = calls.find((c) => c.path === '/inbound/putaway');
    expect(putaway?.body).toMatchObject({
      lineId: 'ln-1',
      toLocationId: 'l-prev',
      quantity: 50,
    });
  });

  it('대상지를 안 고르면 적치할 수 없다', () => {
    renderSheet();
    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
  });

  it('대상지를 바꿔 재제출하면 멱등키가 회전한다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    renderSheet({}, calls);

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'B-05-03');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    const putawayCalls = () =>
      calls.filter((c) => c.path === '/inbound/putaway');
    await waitFor(() => expect(putawayCalls()).toHaveLength(1));
    const [first] = putawayCalls();
    expect(first.idempotencyKey).toBeTruthy();
    expect(first.body).toMatchObject({
      toLocationId: 'l-dst',
      idempotencyKey: first.idempotencyKey,
    });

    await user.click(screen.getByRole('button', { name: '변경' }));
    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'C-09-01');
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    await waitFor(() => expect(putawayCalls()).toHaveLength(2));
    const [, second] = putawayCalls();
    expect(second.idempotencyKey).toBeTruthy();
    expect(second.body).toMatchObject({
      toLocationId: 'l-dst2',
      idempotencyKey: second.idempotencyKey,
    });
    expect(second.idempotencyKey).not.toBe(first.idempotencyKey);
  });

  it('값이 안 바뀐 재시도는 같은 멱등키를 유지한다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    renderSheet({ lastDest: LAST_DEST }, calls, {
      failPutawayOnce: true,
    });

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    const putawayCalls = () =>
      calls.filter((c) => c.path === '/inbound/putaway');
    // The actual runner automatically resolves the first transport failure with its original key.
    await waitFor(() => expect(putawayCalls()).toHaveLength(2));
    const [first] = putawayCalls();
    const [, second] = putawayCalls();

    expect(second.idempotencyKey).toBe(first.idempotencyKey);
    expect(second.body).toMatchObject({ idempotencyKey: first.idempotencyKey });
  });

  it('적치 전 재조회가 언마운트 뒤 끝나도 상태 갱신이나 적치 명령을 실행하지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    let holdRead = false;
    let releaseRead = () => {};
    const readGate = new Promise<void>((resolve) => {
      releaseRead = resolve;
    });
    const heldRead = vi.fn();
    const { onDone, unmount } = renderSheet({ lastDest: LAST_DEST }, calls, {
      beforeReceiptRead: () => {
        if (!holdRead) return;
        heldRead();
        return readGate;
      },
    });

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    const submit = screen.getByRole('button', { name: '적치' });
    await waitFor(() => expect(submit).toBeEnabled());

    holdRead = true;
    await user.click(submit);
    await waitFor(() => expect(heldRead).toHaveBeenCalledTimes(1));

    unmount();
    vi.stubGlobal('window', undefined);
    try {
      releaseRead();
      await readGate;
      await new Promise((resolve) => setTimeout(resolve, 0));
    } finally {
      vi.unstubAllGlobals();
    }

    expect(
      calls.filter((call) => call.path === '/inbound/putaway')
    ).toHaveLength(0);
    expect(onDone).not.toHaveBeenCalled();
  });

  it('target 이 바뀌면(언마운트 없이) 이전 라인의 대상지가 새 라인에 남지 않는다', async () => {
    const user = userEvent.setup();
    const { rerender } = renderSheet({
      lastDest: LAST_DEST,
    });

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );

    // 대상지뿐 아니라 수량도 라인 A 에서 건드린다 — 65번 줄(리셋)이 없으면
    // 이 501 이 라인 B 프리필로 새어 들어간다. NumberPad 는 자릿수를 누적하므로
    // 50 에서 '1' 을 누르면 501 이 된다.
    await user.click(screen.getByRole('button', { name: '1' }));
    expect(screen.getByText('501', { selector: 'output' })).toBeInTheDocument();

    const nextTarget: PutawayTarget = {
      ...TARGET,
      lineId: 'ln-2',
      skuCode: 'CT-002',
      skuName: '린넨팬츠',
    };
    rerender(
      <PutawaySheet
        target={nextTarget}
        warehouseId="w-1"
        lastDest={LAST_DEST}
        onDone={vi.fn()}
        onCancel={vi.fn()}
      />
    );

    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
    expect(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    ).toBeInTheDocument();
    expect(
      screen.queryByText('A-01-01', { selector: 'span' })
    ).not.toBeInTheDocument();
    // 새 라인의 잔여(50)로 프리필이 복원됐다 — 501 이 새지 않았다.
    expect(screen.getByText('50', { selector: 'output' })).toBeInTheDocument();
  });

  it('잔여 수량을 프리필하고 초과 입력이면 적치를 막는다', async () => {
    const user = userEvent.setup();
    renderSheet({ lastDest: LAST_DEST });

    expect(screen.getByText(/입고기본존 · 잔여 50개/)).toBeInTheDocument();

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );

    // NumberPad 는 자릿수를 누적한다 — 50 에서 1 을 누르면 501 이 되어 잔여를 넘는다.
    await user.click(screen.getByRole('button', { name: '1' }));
    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
  });

  it('출발지는 대상 로케이션 후보에서 제외한다', async () => {
    const user = userEvent.setup();
    renderSheet();

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'INB');

    expect(
      await screen.findByRole('button', { name: 'B-05-03' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '입고기본존' })
    ).not.toBeInTheDocument();
  });

  it('구형 서버의 비활성·시스템·속성 누락 결과는 클릭과 완전일치 자동선택에서 제외한다', async () => {
    const user = userEvent.setup();
    renderSheet();

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'LEGACY');

    expect(
      await screen.findByRole('button', { name: 'LEGACY-VALID' })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'LEGACY-INACTIVE' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'LEGACY-SYSTEM' })
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'LEGACY' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
  });

  it('속성이 안전하지 않은 직전 대상지는 재사용 버튼을 노출하지 않는다', () => {
    renderSheet({
      lastDest: {
        id: 'l-system',
        code: '입고기본존',
        isActive: true,
        isSystem: true,
      },
    });

    expect(
      screen.queryByRole('button', { name: '직전 대상지 입고기본존 사용' })
    ).not.toBeInTheDocument();
  });

  it('검색 결과가 출발지뿐이면 못 찾음이 아니라 출발지라고 알린다', async () => {
    const user = userEvent.setup();
    renderSheet();

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'ONLYORIGIN');

    expect(
      await screen.findByText('여기가 출발지예요. 다른 로케이션을 고르세요.')
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '입고기본존' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
  });

  it('안전하지 않은 결과뿐이면 출발지라고 잘못 안내하지 않는다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    renderSheet({}, calls);

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'UNSAFEONLY');

    await waitFor(() =>
      expect(calls.some((c) => c.path.includes('UNSAFEONLY'))).toBe(true)
    );
    await waitFor(() =>
      expect(
        screen.queryByText('여기가 출발지예요. 다른 로케이션을 고르세요.')
      ).not.toBeInTheDocument()
    );
    expect(
      screen.queryByRole('button', { name: 'UNSAFEONLY' })
    ).not.toBeInTheDocument();
  });

  it('검색 결과가 0건이면 출발지 안내 문구를 보여주지 않는다', async () => {
    // R1 의 구분(rawLocationResults.length > 0 이 onlyOriginMatched 의 조건)을
    // 대조 케이스로 고정한다 — "진짜 못 찾음"과 "결과는 있는데 전부 출발지"는
    // 다른 사실이라 서로 다른 문구를 써야 하고, 이 테스트는 전자에서 후자의
    // 문구가 새지 않음을 잠근다.
    const user = userEvent.setup();
    const calls: Call[] = [];
    renderSheet({}, calls);

    await user.type(screen.getByLabelText('대상 로케이션 검색'), 'NOWHERE-XYZ');

    // 검색 요청이 실제로 나가고(응답은 0건) 화면에 반영될 시간을 준 뒤에
    // 확인한다 — 안 그러면 "아직 응답 전이라 그냥 안 보임"과 구분이 안 된다.
    await waitFor(() =>
      expect(calls.some((c) => c.path.includes('NOWHERE-XYZ'))).toBe(true)
    );
    await waitFor(() =>
      expect(
        screen.queryByText('여기가 출발지예요. 다른 로케이션을 고르세요.')
      ).not.toBeInTheDocument()
    );
  });

  it('출발지 코드를 정확히 입력해도 자동선택되지 않는다', async () => {
    const user = userEvent.setup();
    renderSheet();

    // 완전일치 대상(코드 == 검색어)이 바로 출발지 자신이다 — 목록 필터(:151)와
    // 별개로 자동선택 로직(:50-52)도 출발지를 제외해야 한다.
    await user.type(screen.getByLabelText('대상 로케이션 검색'), '입고기본존');

    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'B-05-03' })
      ).toBeInTheDocument()
    );
    expect(
      screen.queryByRole('button', { name: '입고기본존' })
    ).not.toBeInTheDocument();
    // 자동선택됐다면 검색 목록 자체가 "선택된 대상지" 배지로 바뀌어 있을 것이다.
    expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
  });

  it('수량을 바꾸면 멱등키가 회전한다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    const { onDone } = renderSheet({ lastDest: LAST_DEST }, calls);

    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    // Wait for the first preflight and command to finish before editing its input.
    await waitFor(() => expect(onDone).toHaveBeenCalledTimes(1));

    // 같은 라인·같은 대상지인데 수량만 바꿔 재제출한다.
    // 50 → 지우기 → 5 → 지우기 → 0 → '3' → 3.
    await user.click(screen.getByRole('button', { name: '지우기' }));
    await user.click(screen.getByRole('button', { name: '지우기' }));
    await user.click(screen.getByRole('button', { name: '3' }));
    await waitFor(() =>
      expect(screen.getByRole('button', { name: '적치' })).toBeEnabled()
    );
    await user.click(screen.getByRole('button', { name: '적치' }));

    await waitFor(() =>
      expect(calls.filter((c) => c.path === '/inbound/putaway')).toHaveLength(2)
    );
    const putaways = calls.filter((c) => c.path === '/inbound/putaway');
    expect(putaways).toHaveLength(2);
    expect(putaways[0].idempotencyKey).not.toBe(putaways[1].idempotencyKey);
    expect(putaways[1].body).toMatchObject({ quantity: 3 });
  });

  describe('평소 선반', () => {
    const USUAL = {
      usualLocationId: 'l-usual',
      usualLocationCode: 'U-01-01',
      canRememberUsual: false,
    };

    it('평소 선반이 있으면 대상지로 미리 넣고, 적치는 정하자고 보내지 않는다', async () => {
      const calls: Call[] = [];
      renderSheet({}, calls, { receipt: USUAL });
      const dialog = await screen.findByRole('dialog', { name: '적치' });
      await waitFor(() => expect(dialog).toHaveTextContent('U-01-01평소 선반'));
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
      const submit = screen.getByRole('button', { name: '적치' });
      await waitFor(() => expect(submit).toBeEnabled());
      await userEvent.click(submit);
      await waitFor(() =>
        expect(
          calls.find((c) => c.path === '/inbound/putaway')?.body
        ).toMatchObject({
          toLocationId: 'l-usual',
        })
      );
      expect(
        calls.find((c) => c.path === '/inbound/putaway')?.body
      ).not.toHaveProperty('rememberAsUsual');
    });

    it('미리 넣은 평소 선반을 «변경»으로 비우면 다시 채우지 않고 고를 수 있게 남긴다', async () => {
      renderSheet({}, [], { receipt: USUAL });
      await screen.findByText('평소 선반');
      await userEvent.click(screen.getByRole('button', { name: '변경' }));
      expect(
        await screen.findByRole('button', { name: '평소 선반 U-01-01 사용' })
      ).toBeInTheDocument();
      expect(screen.getByRole('button', { name: '적치' })).toBeDisabled();
    });

    it('평소 선반이 비어 있으면 찍은 선반을 정하자고 켜 두고, 정했으면 알린다', async () => {
      const calls: Call[] = [];
      const { onDone } = renderSheet({}, calls, {
        receipt: {
          usualLocationId: null,
          usualLocationCode: null,
          canRememberUsual: true,
        },
        putawayResponse: { success: true, usualShelfSet: true },
      });
      await waitFor(() =>
        expect(
          screen.queryByText('입고 상태를 다시 확인해 주세요.')
        ).not.toBeInTheDocument()
      );
      const submit = screen.getByRole('button', { name: '적치' });
      scanHid(submit, 'B-05-03');
      const toggle = await screen.findByRole('checkbox', {
        name: /이 선반을 평소 선반으로 정하기/,
      });
      expect(toggle).toBeChecked();
      await waitFor(() => expect(submit).toBeEnabled());
      await userEvent.click(submit);
      await waitFor(() => expect(onDone).toHaveBeenCalled());
      expect(
        calls.find((c) => c.path === '/inbound/putaway')?.body
      ).toMatchObject({
        toLocationId: 'l-dst',
        rememberAsUsual: true,
      });
      expect(onDone).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'l-dst' }),
        50,
        true
      );
    });

    it('다른 창고에 평소 선반이 있거나 옛 서버라 정할 수 없으면 묻지 않는다', async () => {
      renderSheet({}, [], {
        receipt: {
          usualLocationId: null,
          usualLocationCode: null,
          canRememberUsual: false,
        },
      });
      await waitFor(() =>
        expect(
          screen.queryByText('입고 상태를 다시 확인해 주세요.')
        ).not.toBeInTheDocument()
      );
      const submit = screen.getByRole('button', { name: '적치' });
      scanHid(submit, 'B-05-03');
      await screen.findByText('B-05-03');
      expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    });

    it('적치를 누르고 입고 상태를 다시 읽는 동안에도 토글과 멱등 키가 흔들리지 않는다', async () => {
      const calls: Call[] = [];
      renderSheet({}, calls, {
        receiptDelayMs: 50,
        receipt: {
          usualLocationId: null,
          usualLocationCode: null,
          canRememberUsual: true,
        },
      });
      await waitFor(() =>
        expect(
          screen.queryByText('입고 상태를 다시 확인해 주세요.')
        ).not.toBeInTheDocument()
      );
      const submit = screen.getByRole('button', { name: '적치' });
      scanHid(submit, 'B-05-03');
      await screen.findByRole('checkbox', {
        name: /이 선반을 평소 선반으로 정하기/,
      });
      await waitFor(() => expect(submit).toBeEnabled());
      await userEvent.click(submit);
      // 다시 읽는 중 — 상태가 비어도 «정할 수 있음»은 이 줄에서 받은 값 그대로다.
      expect(screen.getByRole('checkbox')).toBeChecked();
      await waitFor(() =>
        expect(calls.filter((c) => c.path === '/inbound/putaway')).toHaveLength(
          1
        )
      );
      expect(
        calls.find((c) => c.path === '/inbound/putaway')?.body
      ).toMatchObject({ rememberAsUsual: true });
    });
  });
});

describe('기다리는 주문', () => {
  const WAITING = [{ skuId: 's1', orders: 2, qty: 5 }];

  it('이 상품을 기다리는 주문과 왜 선반에 넣어야 하는지 보인다', async () => {
    renderSheet({}, [], { waiting: WAITING });
    expect(
      await screen.findByText(/기다리는 주문 2건 · 5개/)
    ).toHaveTextContent(
      '기다리는 주문 2건 · 5개 — 선반에 넣어야 출고할 수 있어요.'
    );
  });

  it('기다리는 주문이 없으면 아무것도 보이지 않는다', async () => {
    const calls: Call[] = [];
    renderSheet({}, calls, { waiting: [] });
    await waitFor(() =>
      expect(calls.some((c) => c.path.startsWith('/waiting-orders?'))).toBe(
        true
      )
    );
    expect(await screen.findByText(/잔여 50개/)).toBeInTheDocument();
    expect(screen.queryByText(/기다리는 주문/)).not.toBeInTheDocument();
  });

  it('확인하지 못해도 적치는 그대로 된다', async () => {
    const user = userEvent.setup();
    const calls: Call[] = [];
    const onDone = vi.fn();
    renderSheet({ lastDest: LAST_DEST, onDone }, calls, { waiting: 'error' });
    expect(
      await screen.findByText('기다리는 주문을 확인하지 못했어요.')
    ).toBeInTheDocument();
    await user.click(
      screen.getByRole('button', { name: '직전 대상지 A-01-01 사용' })
    );
    const submit = screen.getByRole('button', { name: '적치' });
    await waitFor(() => expect(submit).toBeEnabled());
    await user.click(submit);
    await waitFor(() => expect(onDone).toHaveBeenCalled());
  });
});
