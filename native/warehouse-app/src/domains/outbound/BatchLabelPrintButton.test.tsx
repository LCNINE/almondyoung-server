import { describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../../app/session-context';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import {
  createMemoryPrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { ConflictError, type ApiClient } from '../../core/data/httpClient';
import type { Session } from '../../core/auth/session';
import {
  LABEL_PRINTER_KEY,
  PrinterError,
} from '../../core/hardware/print/labelPrinter';
import { BatchLabelPrintButton } from './BatchLabelPrintButton';

const session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout: async () => {},
  subscribe: () => () => {},
} satisfies Session;

const BATCH_KEY = 'almondwms.labelPrinter.batch.b-1';
const NOW = new Date('2026-09-27T01:00:00.000Z');

type Item = { id: string; shipmentId: string; status: string };

function mount(opts: {
  workItems?: Item[] | (() => Promise<Item[]>);
  label?: (shipmentId: string) => Promise<unknown>;
  states?: () => Array<{ shipmentId: string; state: string }>;
  print?: (target: string, text: string) => Promise<void>;
  prefs?: DevicePrefs;
  onRunningChange?: (running: boolean) => void;
  afterPrinted?: string;
  confirmFails?: boolean;
  statesFail?: () => boolean;
  /** 첫 판정 응답을 이 약속이 풀릴 때까지 붙잡는다 — 그때의 판정으로 */
  holdFirstStates?: Promise<void>;
  autoPrint?: boolean;
}) {
  let statesCalls = 0;
  const paths: string[] = [];
  const confirms: Array<{ path: string; body: unknown }> = [];
  const client: ApiClient = {
    request: (async (o: { path: string; body?: unknown }) => {
      if (o.path === '/outbound-batches/b-1/waybill-label-states') {
        if (opts.statesFail?.()) throw new Error('states failed');
        statesCalls += 1;
        if (statesCalls === 1 && opts.holdFirstStates) {
          const early = opts.states?.() ?? [];
          await opts.holdFirstStates;
          return early.map((s) => ({
            workItemId: `w-${s.shipmentId}`,
            changes: [],
            issue: null,
            ...s,
          }));
        }
        return (opts.states?.() ?? []).map((s) => ({
          workItemId: `w-${s.shipmentId}`,
          changes: [],
          issue: null,
          ...s,
        }));
      }
      if (/\/label-prints$/.test(o.path)) {
        confirms.push({ path: o.path, body: o.body });
        if (opts.confirmFails) throw new Error('confirm failed');
        return undefined;
      }
      paths.push(o.path);
      if (o.path === '/outbound-batches/b-1/work-items') {
        const w = opts.workItems ?? [];
        return typeof w === 'function' ? w() : w;
      }
      const m = /^\/shipments\/([^/]+)\/waybill\/label$/.exec(o.path);
      if (m) {
        return opts.label
          ? opts.label(m[1])
          : {
              waybillId: `w-${m[1]}`,
              trackingNo: `T-${m[1]}`,
              format: 'zpl',
              data: `^XA${m[1]}^XZ`,
              pages: 1,
              fingerprint: `fp-${m[1]}`,
              revision: 1,
            };
      }
      throw new Error(`GET ${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const prefs =
    opts.prefs ?? createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
  const print = vi.fn(opts.print ?? (async () => {}));
  const wrapper = ({ children }: { children: ReactNode }) => (
    <SessionProvider session={session}>
      <QueryClientProvider client={new QueryClient()}>
        <ApiClientProvider client={client}>{children}</ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  const { unmount } = render(
    <BatchLabelPrintButton
      batchId="b-1"
      prefs={prefs}
      print={print}
      now={() => NOW}
      onRunningChange={opts.onRunningChange}
      afterPrinted={opts.afterPrinted}
      autoPrint={opts.autoPrint}
    />,
    { wrapper }
  );
  return { paths, print, prefs, confirms, unmount };
}

const items: Item[] = [
  { id: '1', shipmentId: 'a', status: 'queued' },
  { id: '2', shipmentId: 'b', status: 'completed' },
  { id: '3', shipmentId: 'c', status: 'picking' },
  { id: '4', shipmentId: 'd', status: 'excluded' },
];

describe('BatchLabelPrintButton', () => {
  it('출고·제외 상자를 빼고 확인 후 순서대로 찍고 기록한다', async () => {
    const { print, prefs } = mount({ workItems: items });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: '인쇄' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 2 · 실패 0 · 미인쇄 0'
    );
    // 스풀러가 받았다는 뜻일 뿐 종이가 나왔다는 뜻이 아니다.
    expect(
      screen.getByText(
        '«보냄»은 인쇄 대기열이 받았다는 뜻이에요. 종이 2장이 나왔는지 프린터에서 확인해 주세요.'
      )
    ).toBeInTheDocument();
    // 거절 건이 없으면 사유 목록도 없다.
    expect(screen.queryByRole('list')).toBeNull();
    expect(print.mock.calls).toEqual([
      ['spooler://XP', '^XAa^XZ'],
      ['spooler://XP', '^XAc^XZ'],
    ]);
    expect(prefs.get(BATCH_KEY)).toBe(NOW.toISOString());
  });

  it('이 기기에서 이미 인쇄한 배치면 확인창이 알린다', async () => {
    const prefs = createMemoryPrefs({
      [LABEL_PRINTER_KEY]: 'spooler://XP',
      [BATCH_KEY]: '2026-09-27T00:12:00.000Z',
    });
    mount({ workItems: items, prefs });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('이미 인쇄했어요');
  });

  it('취소하면 아무것도 찍지 않는다', async () => {
    const { print, prefs } = mount({ workItems: items });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog');
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(print).not.toHaveBeenCalled();
    expect(prefs.get(BATCH_KEY)).toBeNull();
  });

  it('거절 건은 사유별로 묶어 보이고, 「바뀐·미출력 송장만 다시」는 그 건만 다시 부른다', async () => {
    let failB = true;
    const { paths } = mount({
      states: () =>
        failB
          ? [
              { shipmentId: 'a', state: 'current' },
              { shipmentId: 'b', state: 'never_printed' },
            ]
          : [],
      workItems: [
        { id: '1', shipmentId: 'a', status: 'queued' },
        { id: '2', shipmentId: 'b', status: 'queued' },
      ],
      label: async (id) => {
        if (id === 'b' && failB)
          throw new ConflictError(
            'WAYBILL_STALE: waybill w-b changed',
            'CONFLICT'
          );
        return {
          waybillId: `w-${id}`,
          trackingNo: `T-${id}`,
          format: 'zpl',
          data: `^XA${id}^XZ`,
          pages: 1,
          fingerprint: `fp-${id}`,
          revision: 1,
        };
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 1 · 실패 1 · 미인쇄 0'
    );
    expect(screen.getByText(/재발급을 요청해 주세요/)).toHaveTextContent('1건');

    expect(await screen.findByText('재출력 필요 1')).toBeInTheDocument();
    paths.length = 0;
    await userEvent.click(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    );
    // 방금 한 장을 찍어 이 기기 기록이 생겼지만, 다시 보내는 건 안 나온 건뿐이라 중복 경고는 거짓말이다.
    const retryDialog = await screen.findByRole('dialog', {
      name: '송장 1건을 인쇄할까요?',
    });
    failB = false;
    expect(retryDialog).toHaveTextContent(
      '바뀌었거나 인쇄되지 않은 1건만 다시 보내요. 인쇄가 끝날 때까지 이 화면을 떠나지 마세요.'
    );
    expect(retryDialog).not.toHaveTextContent('이미 인쇄했어요');
    await userEvent.click(
      within(retryDialog).getByRole('button', { name: '인쇄' })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 1 · 실패 0 · 미인쇄 0'
    );
    expect(paths).toEqual(['/shipments/b/waybill/label']);
  });

  it('프린터 실패면 멈추고 현장 문장과 미인쇄 수를 보인다', async () => {
    mount({
      workItems: [
        { id: '1', shipmentId: 'a', status: 'queued' },
        { id: '2', shipmentId: 'b', status: 'queued' },
      ],
      print: async () => {
        throw new PrinterError("cannot open printer 'XP': 1801");
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 0 · 실패 0 · 미인쇄 2'
    );
    expect(screen.queryByText(/종이 \d+장이 나왔는지/)).toBeNull();
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('프린터로 보내지 못했어요');
    expect(alert).toHaveTextContent('프린터를 Windows 에서 찾지 못했어요');
    expect(alert).not.toHaveTextContent('cannot open printer');
  });

  it('보낸 결과는 «프린터로 보냄»으로 적고 종이가 나왔다고 말하지 않는다', async () => {
    mount({ workItems: [{ id: '1', shipmentId: 'a', status: 'queued' }] });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '프린터로 보냄 1 · 실패 0 · 미인쇄 0'
    );
    expect(screen.queryByText(/인쇄 완료|출력 완료/)).toBeNull();
  });

  it('품목이 많아 여러 장인 송장은 장수 안내에 추가 쪽까지 센다', async () => {
    mount({
      workItems: items,
      label: async (id) => ({
        waybillId: `w-${id}`,
        trackingNo: `T-${id}`,
        format: 'zpl',
        data: `^XA${id}^XZ`,
        pages: id === 'a' ? 3 : 1,
        fingerprint: `fp-${id}`,
        revision: 1,
      }),
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: '인쇄' }));
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 2 · 실패 0 · 미인쇄 0'
    );
    expect(
      screen.getByText(
        '«보냄»은 인쇄 대기열이 받았다는 뜻이에요. 종이 4장이 나왔는지 프린터에서 확인해 주세요.'
      )
    ).toBeInTheDocument();
  });

  it('드라이버가 거절하면 전원·연결이 아니라 거절 사유만 알린다', async () => {
    mount({
      workItems: [{ id: '1', shipmentId: 'a', status: 'queued' }],
      print: async () => {
        throw new PrinterError(
          'printer paper too small: 800x400, label 800x984'
        );
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    const alert = await screen.findByText(/드라이버의 용지가 송장보다 작아요/);
    expect(alert.closest('[role="alert"]')).not.toHaveTextContent(
      '프린터로 보내지 못했어요'
    );
  });

  it('한 장도 못 찍었으면 이 기기 인쇄 기록을 남기지 않는다', async () => {
    const { prefs } = mount({
      workItems: [{ id: '1', shipmentId: 'a', status: 'queued' }],
      label: async () => {
        throw new ConflictError(
          'WAYBILL_NOT_DISPATCHABLE: shipment a',
          'CONFLICT'
        );
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 0 · 실패 1'
    );
    expect(prefs.get(BATCH_KEY)).toBeNull();
  });

  it('인쇄 중 「중지」하면 남은 건을 미인쇄로 두고 다시 이어 찍을 수 있다', async () => {
    let release: (v: unknown) => void = () => {};
    let printedA = false;
    const { print } = mount({
      // 서버 판정은 인쇄 확인을 받으면 그 상자를 current 로 돌려준다
      states: () => [
        { shipmentId: 'a', state: printedA ? 'current' : 'never_printed' },
        { shipmentId: 'b', state: 'never_printed' },
      ],
      print: async () => {
        printedA = true;
      },
      workItems: [
        { id: '1', shipmentId: 'a', status: 'queued' },
        { id: '2', shipmentId: 'b', status: 'queued' },
      ],
      label: (id) =>
        id === 'a'
          ? new Promise((resolve) => (release = resolve))
          : Promise.resolve({
              waybillId: `w-${id}`,
              trackingNo: `T-${id}`,
              format: 'zpl',
              data: `^XA${id}^XZ`,
              pages: 1,
              fingerprint: `fp-${id}`,
              revision: 1,
            }),
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    await userEvent.click(await screen.findByRole('button', { name: '중지' }));
    release({
      waybillId: 'w-a',
      trackingNo: 'T-a',
      format: 'zpl',
      data: '^XAa^XZ',
      pages: 1,
      fingerprint: 'fp-a',
      revision: 1,
    });
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 1 · 실패 0 · 미인쇄 1'
    );
    expect(print.mock.calls).toEqual([['spooler://XP', '^XAa^XZ']]);
    expect(screen.queryByRole('button', { name: '중지' })).toBeNull();
    expect(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeEnabled();
  });

  // 인쇄 중 예외가 새면 phase 가 running 에 남아 화면 이동이 영영 막힌다.
  it('인쇄 도중 예상 못 한 예외가 나도 running 에 갇히지 않는다', async () => {
    const base = createMemoryPrefs({ [LABEL_PRINTER_KEY]: 'spooler://XP' });
    const prefs: DevicePrefs = {
      ...base,
      set: (key, value) => {
        if (key === BATCH_KEY) throw new Error('storage broke');
        base.set(key, value);
      },
    };
    const running: boolean[] = [];
    mount({ workItems: items, prefs, onRunningChange: (r) => running.push(r) });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '알 수 없는 오류가 발생했어요.'
    );
    expect(screen.getByRole('button', { name: '송장 인쇄' })).toBeEnabled();
    expect(screen.queryByRole('button', { name: '중지' })).toBeNull();
    expect(running).toEqual([true, false]);
  });

  it('인쇄할 상자가 없으면 확인창 없이 알린다', async () => {
    mount({ workItems: [{ id: '1', shipmentId: 'a', status: 'completed' }] });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '인쇄할 상자가 없어요'
    );
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('다시 눌렀는데 인쇄할 상자가 없으면 지난 결과 요약을 남기지 않는다', async () => {
    let current: Item[] = [{ id: '1', shipmentId: 'a', status: 'queued' }];
    mount({ workItems: async () => current });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    await screen.findByRole('status');

    current = [{ id: '1', shipmentId: 'a', status: 'completed' }];
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '인쇄할 상자가 없어요'
    );
    expect(screen.queryByRole('status')).toBeNull();
  });

  it('프린터 미설정이면 조회도 하지 않고 안내한다', async () => {
    const { paths } = mount({ workItems: items, prefs: createMemoryPrefs() });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      '설정에서 지정해 주세요'
    );
    expect(paths).toEqual([]);
  });

  it('work-items 조회가 실패하면 확인창 없이 안내하고 기록하지 않는다', async () => {
    const { prefs } = mount({
      workItems: async () => {
        throw new Error('GET /outbound-batches/b-1/work-items → 500');
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '서버에 문제가 있어요'
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(prefs.get(BATCH_KEY)).toBeNull();
  });

  it('조회 중 연타해도 work-items 를 한 번만 부른다', async () => {
    let release: (v: Item[]) => void = () => {};
    const { paths } = mount({
      workItems: () => new Promise<Item[]>((resolve) => (release = resolve)),
    });
    const button = screen.getByRole('button', { name: '송장 인쇄' });
    await userEvent.click(button);
    await userEvent.click(button);
    release(items);
    await screen.findByRole('dialog');
    expect(paths.filter((p) => p.endsWith('/work-items'))).toHaveLength(1);
  });

  it('인쇄한 건마다 지문으로 출력 확인을 보낸다', async () => {
    const { confirms } = mount({ workItems: items });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    await screen.findByRole('status');
    expect(confirms).toEqual([
      {
        path: '/shipments/a/waybill/label-prints',
        body: { fingerprint: 'fp-a' },
      },
      {
        path: '/shipments/c/waybill/label-prints',
        body: { fingerprint: 'fp-c' },
      },
    ]);
  });

  it('재출력 필요 N 을 보이고, 다시 누르면 그 N 건만 인쇄한다', async () => {
    const { paths, confirms } = mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'current' },
        { shipmentId: 'c', state: 'reprint_required' },
      ],
    });
    expect(await screen.findByText('재출력 필요 1')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    await screen.findByRole('status');
    paths.length = 0;
    confirms.length = 0;
    await userEvent.click(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '송장 1건을 인쇄할까요?',
    });
    await userEvent.click(within(dialog).getByRole('button', { name: '인쇄' }));
    await screen.findByText('보냄 1 · 실패 0 · 미인쇄 0', { exact: false });
    expect(paths).toEqual(['/shipments/c/waybill/label']);
    expect(confirms.map((c) => c.path)).toEqual([
      '/shipments/c/waybill/label-prints',
    ]);
  });

  it('서버 판정에 재출력 대상이 있으면 이 기기에서 인쇄한 적이 없어도 「바뀐·미출력 송장만 다시」가 보인다', async () => {
    const { paths } = mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'never_printed' },
        { shipmentId: 'c', state: 'reprint_required' },
      ],
    });
    expect(await screen.findByText('재출력 필요 2')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    );
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    expect(dialog).toHaveTextContent(
      '바뀌었거나 인쇄되지 않은 2건만 다시 보내요.'
    );
    // 대상은 누를 때 서버에서 새로 받는다 — work-items 는 부르지 않는다.
    expect(paths).not.toContain('/outbound-batches/b-1/work-items');
  });

  it('재출력 대상이 0 이면 「바뀐·미출력 송장만 다시」가 없다', async () => {
    mount({
      workItems: items,
      states: () => [{ shipmentId: 'a', state: 'current' }],
    });
    await screen.findByRole('button', { name: '송장 인쇄' });
    // 판정 조회가 끝날 때까지 기다린다 — 끝나기 전엔 원래 없다.
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.queryByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeNull();
    expect(screen.queryByText(/재출력 필요/)).toBeNull();
  });

  it('아직 아무것도 안 나간 배치는 «송장 인쇄» 하나가 주 버튼이다 — 같은 일을 하는 «다시»·«재출력 필요» 는 없다', async () => {
    mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'never_printed' },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    const printButton = await screen.findByRole('button', {
      name: '송장 인쇄',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.queryByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeNull();
    expect(screen.queryByText(/재출력 필요/)).toBeNull();
    expect(printButton.className).not.toContain('bg-white');
  });

  it('일부만 나갔으면 «바뀐·미출력 송장만 다시» 가 주 버튼이고 «송장 인쇄» 는 보조다', async () => {
    mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'current' },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    const retry = await screen.findByRole('button', {
      name: '바뀐·미출력 송장만 다시',
    });
    expect(retry.className).not.toContain('bg-white');
    expect(
      screen.getByRole('button', { name: '송장 인쇄' }).className
    ).toContain('bg-white');
  });

  it('인쇄가 나가면 다음 할 일을 이어 말한다', async () => {
    mount({
      workItems: items,
      afterPrinted: 'F1 «출고 검수»에서 송장을 찍으세요.',
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(
      await screen.findByText('F1 «출고 검수»에서 송장을 찍으세요.')
    ).toBeInTheDocument();
  });

  it('한 장도 안 나갔으면 다음 할 일을 말하지 않는다', async () => {
    mount({
      workItems: items,
      afterPrinted: 'F1 «출고 검수»에서 송장을 찍으세요.',
      print: async () => {
        throw new PrinterError('offline');
      },
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    await screen.findByRole('status');
    expect(
      screen.queryByText('F1 «출고 검수»에서 송장을 찍으세요.')
    ).toBeNull();
  });

  it('아무것도 나가지 않은 배치에 판정 밖 상자(외부 송장 등)가 섞여 있어도 «다시» 를 따로 두지 않는다', async () => {
    mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'external' },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    await screen.findByRole('button', { name: '송장 인쇄' });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.queryByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeNull();
  });

  it('화면을 연 뒤 다른 기기가 일부를 뽑았으면 «송장 인쇄» 확인창이 알리고 «다시» 가 나타난다', async () => {
    let printedElsewhere = false;
    mount({
      workItems: items,
      states: () => [
        {
          shipmentId: 'a',
          state: printedElsewhere ? 'current' : 'never_printed',
        },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    const printButton = await screen.findByRole('button', {
      name: '송장 인쇄',
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.queryByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeNull();
    printedElsewhere = true;
    await userEvent.click(printButton);
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    expect(dialog).toHaveTextContent('이미 인쇄한 송장이 1건 있어요');
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    expect(
      await screen.findByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeInTheDocument();
  });

  it('송장은 나갔는데 출력 확인 기록만 실패해도 다음 할 일을 말한다', async () => {
    mount({
      workItems: items,
      afterPrinted: 'F1 «출고 검수»에서 송장을 찍으세요.',
      confirmFails: true,
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    await userEvent.click(
      within(await screen.findByRole('dialog')).getByRole('button', {
        name: '인쇄',
      })
    );
    expect(await screen.findByRole('status')).toHaveTextContent(
      '보냄 0 · 실패 2'
    );
    expect(
      screen.getByText('F1 «출고 검수»에서 송장을 찍으세요.')
    ).toBeInTheDocument();
  });

  it('화면을 열며 시작한 판정 조회가 아직 돌고 있어도 «송장 인쇄» 는 새 판정으로 확인창을 띄운다', async () => {
    let printedElsewhere = false;
    let releaseFirst: () => void = () => {};
    mount({
      workItems: items,
      holdFirstStates: new Promise<void>((resolve) => (releaseFirst = resolve)),
      states: () => [
        {
          shipmentId: 'a',
          state: printedElsewhere ? 'current' : 'never_printed',
        },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    printedElsewhere = true;
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    expect(dialog).toHaveTextContent('이미 인쇄한 송장이 1건 있어요');
    // 늦게 끝난 첫 조회(«아무것도 안 나감»)가 새 판정을 덮지 않는다
    releaseFirst();
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeInTheDocument();
  });

  it('이 기기에서 인쇄한 적이 있어도 서버가 아는 이미 나간 송장 수와 안 나온 것만 뽑는 길을 먼저 알린다', async () => {
    const prefs = createMemoryPrefs({
      [LABEL_PRINTER_KEY]: 'spooler://XP',
      [BATCH_KEY]: '2026-09-27T00:12:00.000Z',
    });
    mount({
      workItems: items,
      prefs,
      states: () => [
        { shipmentId: 'a', state: 'current' },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('이미 인쇄한 송장이 1건 있어요');
    expect(dialog).toHaveTextContent('«바뀐·미출력 송장만 다시»');
  });

  it('판정을 받지 못하면 인쇄는 막지 않고 확인하지 못했다고 알린다', async () => {
    let fail = false;
    mount({ workItems: items, statesFail: () => fail, states: () => [] });
    const printButton = await screen.findByRole('button', {
      name: '송장 인쇄',
    });
    fail = true;
    await userEvent.click(printButton);
    const dialog = await screen.findByRole('dialog', {
      name: '송장 2건을 인쇄할까요?',
    });
    expect(dialog).toHaveTextContent(
      '이미 인쇄한 송장이 있는지 확인하지 못했어요'
    );
    expect(within(dialog).getByRole('button', { name: '인쇄' })).toBeEnabled();
  });

  it('이미 모두 인쇄한 배치면 확인창이 없는 «다시» 단추를 안내하지 않는다', async () => {
    mount({
      workItems: items,
      states: () => [
        { shipmentId: 'a', state: 'current' },
        { shipmentId: 'c', state: 'current' },
      ],
    });
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('이미 인쇄한 송장이 2건 있어요');
    expect(dialog).not.toHaveTextContent('바뀐·미출력 송장만 다시');
  });

  it('새 판정 조회가 실패해도 판정 조회가 멈춰 있지 않고 다음에 다시 받는다', async () => {
    let fail = false;
    mount({
      workItems: items,
      statesFail: () => fail,
      states: () => [
        { shipmentId: 'a', state: 'current' },
        { shipmentId: 'c', state: 'never_printed' },
      ],
    });
    expect(
      await screen.findByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeInTheDocument();
    fail = true;
    await userEvent.click(screen.getByRole('button', { name: '송장 인쇄' }));
    const dialog = await screen.findByRole('dialog');
    expect(dialog).toHaveTextContent('확인하지 못했어요');
    await userEvent.click(within(dialog).getByRole('button', { name: '취소' }));
    // 지난 판정은 남아 «다시» 를 그대로 쓸 수 있다
    expect(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    ).toBeInTheDocument();
    fail = false;
    await userEvent.click(
      screen.getByRole('button', { name: '바뀐·미출력 송장만 다시' })
    );
    expect(
      await screen.findByRole('dialog', { name: '송장 1건을 인쇄할까요?' })
    ).toBeInTheDocument();
  });

  describe('처음 그릴 때 바로 인쇄(autoPrint)', () => {
    const fresh = () => [
      { shipmentId: 'a', state: 'never_printed' },
      { shipmentId: 'c', state: 'never_printed' },
    ];

    it('아무것도 나가지 않았으면 확인창 없이 뽑는다', async () => {
      const { print } = mount({
        workItems: items,
        states: fresh,
        autoPrint: true,
      });
      expect(await screen.findByText(/보냄 2/)).toBeInTheDocument();
      expect(print).toHaveBeenCalledTimes(2);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('판정을 받지 못하면 확인창으로 묻는다', async () => {
      const { print } = mount({
        workItems: items,
        statesFail: () => true,
        autoPrint: true,
      });
      expect(
        await screen.findByRole('dialog', { name: '송장 2건을 인쇄할까요?' })
      ).toHaveTextContent('확인하지 못했어요');
      expect(print).not.toHaveBeenCalled();
    });

    it('이 기기에서 이미 뽑은 배치면 확인창으로 묻는다', async () => {
      const prefs = createMemoryPrefs({
        [LABEL_PRINTER_KEY]: 'spooler://XP',
        [BATCH_KEY]: NOW.toISOString(),
      });
      const { print } = mount({
        workItems: items,
        states: fresh,
        prefs,
        autoPrint: true,
      });
      expect(
        await screen.findByRole('dialog', { name: '송장 2건을 인쇄할까요?' })
      ).toHaveTextContent('이 기기에서');
      expect(print).not.toHaveBeenCalled();
    });

    it('대상을 받는 동안 다른 배치로 옮기면(화면에서 빠지면) 뽑지 않는다', async () => {
      let release = () => {};
      let asked = false;
      const held = new Promise<void>((resolve) => (release = resolve));
      const { print, unmount } = mount({
        workItems: async () => {
          asked = true;
          await held;
          return items;
        },
        states: fresh,
        autoPrint: true,
      });
      await vi.waitFor(() => expect(asked).toBe(true));
      unmount();
      release();
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(print).not.toHaveBeenCalled();
    });

    it('프린터가 없으면 뽑지 않고 안내한다', async () => {
      const { print } = mount({
        workItems: items,
        states: fresh,
        prefs: createMemoryPrefs(),
        autoPrint: true,
      });
      expect(await screen.findByRole('alert')).toBeInTheDocument();
      expect(print).not.toHaveBeenCalled();
    });
  });
});
