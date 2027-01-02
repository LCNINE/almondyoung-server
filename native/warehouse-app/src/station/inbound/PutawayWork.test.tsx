import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { PutawayPendingItem } from '../../domains/inbound/types';
import {
  press,
  renderStation,
  scan,
  stationPrefs,
  typeHuman,
} from '../outbound/__fixtures__/renderStation';
import { PutawayWork } from './PutawayWork';

const item = (
  lineId: string,
  skuId: string,
  skuName: string,
  pendingQty: number,
  extra: Partial<PutawayPendingItem> = {}
): PutawayPendingItem => ({
  source: 'purchase_order',
  canPutaway: true,
  putawayBlockReason: null,
  lineId,
  skuId,
  skuName,
  skuCode: skuId.toUpperCase(),
  pendingQty,
  originLocationId: 'zone-1',
  originLocationCode: 'IN-01',
  receivedAt: new Date().toISOString(),
  ...extra,
});

const SHELVES: Record<string, { id: string; code: string }[][]> = {
  'A-01-08': [[{ id: 'loc-a', code: 'A-01-08' }]],
  'B-02-01': [
    [{ id: 'loc-b10', code: 'B-02-010' }],
    [{ id: 'loc-b', code: 'B-02-01' }],
  ],
  'C-03-02': [[{ id: 'loc-c', code: 'C-03-02' }]],
};

const SKU_OF: Record<string, string> = { '8801': 's1', '8802': 's2' };

interface Call {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
}

async function setup(
  hooks: {
    items?: PutawayPendingItem[];
    pages?: PutawayPendingItem[][];
    listFails?: boolean;
    failList?: () => boolean;
    slowList?: () => boolean;
    shelf?: () => Promise<void>;
    putaway?: (body: { quantity: number }) => void;
    afterPut?: () => Promise<void>;
    listGate?: (cursor: string | null) => Promise<void> | undefined;
    workLogId?: boolean;
  } = {}
) {
  const pending = new Map<string, PutawayPendingItem>();
  const pages = hooks.pages ?? [
    hooks.items ?? [
      item('l1', 's1', '실크모', 30, {
        barcode: '8801',
        usualLocationCode: 'A-01-08',
      }),
      item('l2', 's2', '글루', 5, {
        barcode: '8802',
        canRememberUsual: true,
      }),
    ],
  ];
  for (const page of pages)
    for (const row of page) pending.set(row.lineId, { ...row });
  const placed = new Map<string, { lineId: string; quantity: number }>();
  const calls: Call[] = [];
  let logs = 0;
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.startsWith('/inbound/putaway/pending')) {
        if (hooks.slowList?.())
          await new Promise((resolve) => setTimeout(resolve, 2000));
        if (hooks.listFails || hooks.failList?.())
          throw new ApiError('GET → 503', 503);

        const cursor = new URLSearchParams(o.path.split('?')[1]).get('cursor');
        await hooks.listGate?.(cursor);
        const index = cursor ? Number(cursor) : 0;
        const ids = new Set(pages[index].map((row) => row.lineId));

        return {
          nextCursor: index + 1 < pages.length ? String(index + 1) : null,
          total: pending.size,
          truncated: false,
          items: [...pending.values()]
            .filter((row) => ids.has(row.lineId))
            .map((row) => ({ ...row })),
        };
      }
      if (o.path.startsWith('/locations/warehouses/')) {
        const qs = new URLSearchParams(o.path.split('?')[1]);
        if (qs.get('isSystem') === 'true')
          return {
            items: [
              {
                id: 'zone-1',
                code: 'IN-01',
                displayName: '입고기본존',
                systemRole: 'inbound_default',
              },
              {
                id: 'zone-rework',
                code: 'RW-01',
                displayName: '재작업',
                systemRole: 'outbound_rework',
              },
            ],
            total: 2,
          };

        const search = qs.get('search') ?? '';
        if (search === 'ERR') throw new ApiError('GET → 503', 503);

        await hooks.shelf?.();

        const found = SHELVES[search] ?? [];
        const page = Number(qs.get('page') ?? 1);

        return {
          items: found[page - 1] ?? [],
          total:
            Math.max(0, found.length - 1) * 100 + (found.at(-1)?.length ?? 0),
        };
      }
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        const id = SKU_OF[o.path.split('=')[1]];

        return id
          ? [
              {
                id,
                code: id,
                name: id,
                currentStock: 0,
                safetyStock: 0,
                barcodes: [],
              },
            ]
          : [];
      }
      if (o.path === '/inbound/putaway') {
        const body = o.body as { lineId: string; quantity: number };
        hooks.putaway?.(body);
        const row = pending.get(body.lineId);
        if (!row || row.pendingQty < body.quantity)
          throw new ApiError('POST /inbound/putaway → 400', 400, 'BAD_REQUEST');

        row.pendingQty -= body.quantity;
        if (row.pendingQty === 0) pending.delete(body.lineId);
        logs += 1;
        const workLogId = `log-${logs}`;
        placed.set(workLogId, {
          lineId: body.lineId,
          quantity: body.quantity,
        });
        await hooks.afterPut?.();

        return {
          success: true,
          usualShelfSet: (o.body as { rememberAsUsual?: boolean })
            .rememberAsUsual,
          ...(hooks.workLogId === false ? {} : { workLogId }),
        };
      }
      if (o.path === '/inbound/putaway/cancel') {
        const { workLogId } = o.body as { workLogId: string };
        const done = placed.get(workLogId);
        if (done) {
          const original = pages
            .flat()
            .find((row) => row.lineId === done.lineId);
          const row = pending.get(done.lineId);
          if (row) row.pendingQty += done.quantity;
          else if (original)
            pending.set(done.lineId, {
              ...original,
              pendingQty: done.quantity,
            });
        }

        return { success: true };
      }
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  const prefs = stationPrefs();
  const mount = () =>
    renderStation(() => <PutawayWork />, {
      runtime,
      prefs,
      path: '/putaway',
    });
  const view = mount();

  return {
    view,
    mount,
    pending,
    puts: () => calls.filter((call) => call.path === '/inbound/putaway'),
    cancels: () =>
      calls.filter((call) => call.path === '/inbound/putaway/cancel'),
    lists: () =>
      calls.filter((call) => call.path.startsWith('/inbound/putaway/pending')),
  };
}

const lineOf = (name: string) =>
  screen
    .getByRole('list', { name: '선반에 올릴 상품' })
    .querySelector(`[data-sku-name="${name}"]`) as HTMLElement;

const countOf = (name: string) =>
  lineOf(name)?.querySelector('[data-col="count"]')?.textContent;

const settled = () =>
  waitFor(() =>
    expect(screen.getByRole('region', { name: '적치' })).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );

const ready = async () => {
  await waitFor(() =>
    expect(document.querySelector('[data-sku-name="실크모"]')).not.toBeNull()
  );
  await waitFor(() =>
    expect(screen.getByRole('region', { name: '적치' })).toHaveAttribute(
      'aria-busy',
      'false'
    )
  );
  await act(async () => {});
};

describe('PutawayWork', () => {
  it('선반을 찍으면 지금 줄의 남은 수 전부를 그 선반에 바로 올린다', async () => {
    const { puts } = await setup();
    await ready();
    expect(screen.getByText('선반을 찍으세요')).toBeInTheDocument();
    expect(
      screen.getByText('적치 · 입고기본존에 2종 35개')
    ).toBeInTheDocument();
    const side = screen.getByRole('region', { name: '지금 올릴 상품' });
    expect(within(side).getByText('A-01-08')).toBeInTheDocument();
    expect(
      within(side).getByText(/선반을 찍으면 30개가 올라가요/)
    ).toBeInTheDocument();

    scan('A-01-08');

    await waitFor(() => expect(countOf('실크모')).toBe('30 / 30'));
    expect(puts()).toHaveLength(1);
    expect(puts()[0].body).toMatchObject({
      lineId: 'l1',
      toLocationId: 'loc-a',
      quantity: 30,
    });
    expect(lineOf('실크모').textContent).toContain('다 올림');
    await waitFor(() =>
      expect(lineOf('글루')).toHaveAttribute('aria-current', 'true')
    );
  });

  it('평소 선반이 아닌 선반을 찍어도 묻지 않고 올린다', async () => {
    const { puts } = await setup();
    await ready();

    scan('C-03-02');

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({
      lineId: 'l1',
      toLocationId: 'loc-c',
      quantity: 30,
    });
  });

  it('상품을 찍으면 그 상품 줄이 지금 줄이 된다', async () => {
    await setup();
    await ready();

    scan('8802');

    await waitFor(() =>
      expect(lineOf('글루')).toHaveAttribute('aria-current', 'true')
    );
    const side = screen.getByRole('region', { name: '지금 올릴 상품' });
    expect(within(side).getByText(/글루 · 5개/)).toBeInTheDocument();
  });

  it('일부만 올리기로 10 을 고르면 다음 선반에 10개만 올리고 남은 20 이 지금 줄로 남는다', async () => {
    const { puts } = await setup();
    await ready();

    press('F8');
    expect(
      screen.getByRole('group', { name: '숫자 키패드' })
    ).toBeInTheDocument();
    await typeHuman(['1', '0']);
    expect(
      await screen.findByText('10개만 올려요 · 선반을 찍으세요')
    ).toBeInTheDocument();

    scan('A-01-08');

    await waitFor(() => expect(countOf('실크모')).toBe('10 / 30'));
    expect(puts()[0].body).toMatchObject({ quantity: 10 });
    expect(lineOf('실크모')).toHaveAttribute('aria-current', 'true');
    expect(screen.getByText('선반을 찍으세요')).toBeInTheDocument();
  });

  it('방금 올린 것 되돌리기는 두 번 눌러 마지막 적치를 취소한다', async () => {
    const { cancels } = await setup();
    await ready();
    scan('A-01-08');
    await waitFor(() => expect(countOf('실크모')).toBe('30 / 30'));

    await settled();
    press('F9');
    expect(
      await screen.findByText(
        '한 번 더 누르면 A-01-08 의 30개를 입고존으로 돌려요 · 선반에서 꺼내 입고존에 놓아 주세요'
      )
    ).toBeInTheDocument();
    expect(cancels()).toHaveLength(0);
    press('F9');

    await waitFor(() => expect(cancels()).toHaveLength(1));
    expect(cancels()[0].body).toMatchObject({ workLogId: 'log-1' });
    await waitFor(() => expect(countOf('실크모')).toBe('0 / 30'));
    expect(
      screen.getByRole('button', { name: /방금 올린 것 되돌리기/ })
    ).toBeDisabled();
  });

  it('응답에 작업 기록 id 가 없으면 되돌리기 버튼이 꺼진다', async () => {
    await setup({ workLogId: false });
    await ready();
    scan('A-01-08');
    await waitFor(() => expect(countOf('실크모')).toBe('30 / 30'));

    expect(
      screen.getByRole('button', { name: /방금 올린 것 되돌리기/ })
    ).toBeDisabled();
  });

  it('평소 선반을 기억할 수 있는 줄만 찍은 선반을 기억한다', async () => {
    const { puts } = await setup();
    await ready();
    scan('A-01-08');
    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).not.toHaveProperty('rememberAsUsual');
    expect(screen.queryByText(/평소 선반으로 정했어요/)).toBeNull();

    await waitFor(() =>
      expect(lineOf('글루')).toHaveAttribute('aria-current', 'true')
    );
    await settled();
    scan('C-03-02');

    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].body).toMatchObject({ rememberAsUsual: true });
    expect(
      await screen.findByText(/평소 선반으로 정했어요: C-03-02/)
    ).toBeInTheDocument();
  });

  it('남은 수 초과로 거절되면 목록을 다시 읽고 다음 적치는 새 키다', async () => {
    let first = true;
    const { puts, pending, lists } = await setup({
      putaway: () => {
        if (!first) return;

        first = false;
        const row = pending.get('l1');
        if (row) row.pendingQty = 12;
      },
    });
    await ready();
    const before = lists().length;

    scan('A-01-08');

    expect(await screen.findByRole('alert')).toBeInTheDocument();
    await waitFor(() => expect(lists().length).toBeGreaterThan(before));
    await waitFor(() => expect(countOf('실크모')).toBe('0 / 12'));

    await settled();
    scan('A-01-08');
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].body).toMatchObject({ quantity: 12 });
    expect(puts()[1].idempotencyKey).not.toBe(puts()[0].idempotencyKey);
  });

  it('선반 검색 첫 페이지에 같은 코드가 없으면 다음 페이지까지 보고 선반으로 올린다', async () => {
    const { puts } = await setup();
    await ready();

    scan('B-02-01');

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({ toLocationId: 'loc-b' });
  });

  it('선반 조회가 실패하면 상품으로 넘기지 않는다', async () => {
    const { puts } = await setup();
    await ready();

    scan('ERR');

    expect(
      await screen.findByText('선반을 찾지 못했어요 · 다시 찍어 주세요')
    ).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it('목록이 여러 페이지면 이어 읽는다', async () => {
    await setup({
      pages: [[item('l1', 's1', '실크모', 30)], [item('l3', 's3', '패드', 4)]],
    });
    await ready();

    await waitFor(() => expect(countOf('패드')).toBe('0 / 4'));
    expect(
      screen.getByText('적치 · 입고기본존에 2종 34개')
    ).toBeInTheDocument();
  });

  it('목록을 불러오지 못하면 빈 목록과 다른 안내를 보인다', async () => {
    await setup({ listFails: true });

    expect(
      await screen.findByText('목록을 불러오지 못했어요')
    ).toBeInTheDocument();
    expect(screen.queryByText('올릴 상품이 없어요')).toBeNull();
  });

  it('올릴 상품이 없으면 올릴 상품이 없어요', async () => {
    await setup({ items: [] });

    expect(await screen.findByText('올릴 상품이 없어요')).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: /다른 적치 보기/ })
    ).toBeEnabled();
  });

  it('다른 적치 보기는 지금 적치 화면을 연다', async () => {
    const { view } = await setup();
    await ready();

    press('F12');

    await waitFor(() =>
      expect(view.router.state.location.search).toMatchObject({ all: 1 })
    );
    expect(view.router.state.location.pathname).toBe('/putaway');
  });

  it('보내는 동안은 다른 선반을 찍어도 보내지 않는다', async () => {
    let open: () => void = () => {};
    const gate = new Promise<void>((resolve) => {
      open = resolve;
    });
    const { puts } = await setup({ putaway: () => void gate });
    await ready();
    await userEvent.click(lineOf('실크모'));

    scan('A-01-08');
    scan('C-03-02');
    await act(async () => open());

    await waitFor(() => expect(countOf('실크모')).toBe('30 / 30'));
    expect(puts()).toHaveLength(1);
  });

  it('일부만 올리기에서 수를 누르지 않고 선반을 찍으면 보내지 않는다', async () => {
    const { puts } = await setup();
    await ready();
    press('F8');

    scan('A-01-08');

    expect(
      await screen.findByText('몇 개 올릴지 먼저 누르세요')
    ).toBeInTheDocument();
    expect(puts()).toHaveLength(0);
  });

  it('다시 읽기에 실패하면 올린 수를 서버 목록에 반영된 것으로 치지 않는다', async () => {
    let down = false;
    await setup({ failList: () => down });
    await ready();
    press('F8');
    await typeHuman(['1', '0']);
    down = true;

    scan('A-01-08');

    await waitFor(() => expect(countOf('실크모')).toBe('10 / 30'));
    await act(async () => {});
    expect(countOf('실크모')).toBe('10 / 30');
    const side = screen.getByRole('region', { name: '지금 올릴 상품' });
    expect(within(side).getByText(/실크모 · 20개/)).toBeInTheDocument();
  });

  it('선반을 찾는 동안 화면을 떠나면 늦게 온 결과로 올리지 않는다', async () => {
    let open: () => void = () => {};
    let gated = false;
    const { puts, view } = await setup({
      shelf: () =>
        gated
          ? new Promise((resolve) => {
              open = resolve;
            })
          : Promise.resolve(),
    });
    await ready();
    gated = true;

    scan('A-01-08');
    await act(async () => {});
    view.unmount();
    await act(async () => open());
    await act(async () => {});

    expect(puts()).toHaveLength(0);
  });

  it('결과를 모르는 적치가 남아 있으면 다시 들어와도 선반을 찍어 보내지 않는다', async () => {
    const { puts, view, mount } = await setup({
      putaway: () => {
        throw new ApiError('POST /inbound/putaway → 503', 503);
      },
    });
    await ready();
    scan('A-01-08');
    await waitFor(() => expect(puts()).toHaveLength(1));

    view.unmount();
    mount();
    await waitFor(() =>
      expect(document.querySelector('[data-sku-name="글루"]')).not.toBeNull()
    );
    expect(screen.getByRole('region', { name: '적치' })).toHaveAttribute(
      'aria-busy',
      'true'
    );
    await userEvent.click(lineOf('글루'));
    scan('C-03-02');
    await act(async () => {});
    await act(async () => {});

    expect(
      puts().filter((call) => (call.body as { lineId: string }).lineId === 'l2')
    ).toHaveLength(0);
    expect(new Set(puts().map((call) => call.idempotencyKey)).size).toBe(1);
  });

  it('다시 읽기에 실패한 뒤 다른 경로로 목록이 새로 와도 올린 수를 두 번 빼지 않는다', async () => {
    let down = false;
    const { view } = await setup({ failList: () => down });
    await ready();
    press('F8');
    await typeHuman(['2', '0']);
    down = true;

    scan('A-01-08');
    await waitFor(() => expect(countOf('실크모')).toBe('20 / 30'));
    await act(async () => {});

    down = false;
    await act(async () => {
      await view.queryClient.refetchQueries({ queryKey: ['putaway-pending'] });
    });

    await waitFor(() => expect(countOf('실크모')).toBe('20 / 30'));
    const side = screen.getByRole('region', { name: '지금 올릴 상품' });
    expect(within(side).getByText(/실크모 · 10개/)).toBeInTheDocument();
  });

  it('선반을 찾는 동안에는 줄 고르기와 일부만 올리기를 받지 않는다', async () => {
    let open: () => void = () => {};
    let gated = false;
    const { puts } = await setup({
      shelf: () =>
        gated
          ? new Promise((resolve) => {
              open = resolve;
            })
          : Promise.resolve(),
    });
    await ready();
    gated = true;

    scan('A-01-08');
    await act(async () => {});
    await userEvent.click(lineOf('글루'));
    press('F8');
    expect(screen.queryByRole('group', { name: '숫자 키패드' })).toBeNull();
    expect(lineOf('실크모')).toHaveAttribute('aria-current', 'true');
    await act(async () => open());

    await waitFor(() => expect(puts()).toHaveLength(1));
    expect(puts()[0].body).toMatchObject({ lineId: 'l1', quantity: 30 });
  });

  it('적치 뒤 목록을 다시 읽는 동안에도 바로 되돌리거나 다음 선반을 찍을 수 있다', async () => {
    let slow = false;
    const { puts } = await setup({ slowList: () => slow });
    await ready();
    slow = true;

    scan('A-01-08');
    await waitFor(() => expect(countOf('실크모')).toBe('30 / 30'));
    await settled();
    press('F9');

    expect(
      await screen.findByText(/한 번 더 누르면 A-01-08 의 30개를/)
    ).toBeInTheDocument();
    scan('C-03-02');
    await waitFor(() => expect(puts()).toHaveLength(2));
    expect(puts()[1].body).toMatchObject({ lineId: 'l2', quantity: 5 });
  });

  it('입고기본존이 아닌 곳에서 온 줄은 이 화면에 올리지 않는다', async () => {
    await setup({
      items: [
        item('l1', 's1', '실크모', 30, { barcode: '8801' }),
        item('l9', 's9', '재작업 상품', 4, { originLocationId: 'zone-rework' }),
      ],
    });
    await ready();

    expect(document.querySelector('[data-sku-name="재작업 상품"]')).toBeNull();
    expect(
      screen.getByText('적치 · 입고기본존에 1종 30개')
    ).toBeInTheDocument();
  });

  it('적치 응답이 늦는 사이 읽은 목록은 이미 올린 수를 두 번 빼지 않는다', async () => {
    let release: (() => void) | null = null;
    let slow = false;
    let slowList = false;
    const { view } = await setup({
      slowList: () => slowList,
      afterPut: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
      },
    });
    await ready();
    await userEvent.click(lineOf('실크모'));
    press('F8');
    await typeHuman(['1', '0']);
    slow = true;

    scan('C-03-02');
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => {
      await view.queryClient.refetchQueries({ queryKey: ['putaway-pending'] });
    });
    slowList = true;
    release!();

    expect(
      await screen.findByText(/C-03-02에 10개 올렸어요/)
    ).toBeInTheDocument();
    expect(countOf('실크모')).toBe('10 / 30');
  });

  it('일부만 올리기 수를 빠르게 누르고 지워도 마지막 입력 기준으로 지운다', async () => {
    await setup();
    await ready();
    press('F8');
    await typeHuman(['1']);
    await waitFor(() =>
      expect(
        screen.getByText('1개만 올려요 · 선반을 찍으세요')
      ).toBeInTheDocument()
    );
    await act(() => {
      for (const key of ['2', 'Backspace'])
        window.dispatchEvent(new KeyboardEvent('keydown', { key }));
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));

    expect(
      screen.getByText('1개만 올려요 · 선반을 찍으세요')
    ).toBeInTheDocument();
  });

  it('키보드만으로 다른 상품 줄을 고를 수 있다', async () => {
    await setup();
    await ready();
    expect(lineOf('실크모')).toHaveAttribute('aria-current', 'true');

    within(lineOf('글루')).getByRole('button').focus();
    await userEvent.keyboard('{Enter}');
    expect(lineOf('글루')).toHaveAttribute('aria-current', 'true');

    await typeHuman(['ArrowUp']);
    await waitFor(() =>
      expect(lineOf('실크모')).toHaveAttribute('aria-current', 'true')
    );
  });

  it('쓰기 전에 시작해 커밋 뒤에 끝난 목록도 올린 수를 두 번 빼지 않는다', async () => {
    let release: (() => void) | null = null;
    let slow = false;
    let listHold: Promise<void> | undefined;
    let openList: () => void = () => {};
    let slowList = false;
    const { view } = await setup({
      slowList: () => slowList,
      listGate: () => listHold,
      afterPut: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
      },
    });
    await ready();
    await userEvent.click(lineOf('실크모'));
    press('F8');
    await typeHuman(['1', '0']);
    listHold = new Promise<void>((resolve) => (openList = resolve));
    let refetched: Promise<unknown> = Promise.resolve();
    act(() => {
      refetched = view.queryClient.refetchQueries({
        queryKey: ['putaway-pending'],
      });
    });
    await act(async () => {});
    listHold = undefined;
    slow = true;

    scan('C-03-02');
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => {
      openList();
      await refetched;
    });
    slowList = true;
    release!();

    expect(
      await screen.findByText(/C-03-02에 10개 올렸어요/)
    ).toBeInTheDocument();
    expect(countOf('실크모')).toBe('10 / 30');
  });

  it('여러 페이지를 읽는 사이 다 올린 줄은 되돌린 뒤에도 사라지지 않는다', async () => {
    let release: (() => void) | null = null;
    let slow = false;
    let page2Hold: Promise<void> | undefined;
    let openPage2: () => void = () => {};
    let slowList = false;
    const { view } = await setup({
      pages: [
        [item('l2', 's2', '글루', 5, { barcode: '8802' })],
        [
          item('l1', 's1', '실크모', 30, {
            barcode: '8801',
            usualLocationCode: 'A-01-08',
          }),
        ],
      ],
      slowList: () => slowList,
      listGate: (cursor) => (cursor ? page2Hold : undefined),
      afterPut: async () => {
        if (slow) await new Promise<void>((resolve) => (release = resolve));
      },
    });
    await ready();
    await userEvent.click(lineOf('실크모'));
    page2Hold = new Promise<void>((resolve) => (openPage2 = resolve));
    let refetched: Promise<unknown> = Promise.resolve();
    act(() => {
      refetched = view.queryClient.refetchQueries({
        queryKey: ['putaway-pending'],
      });
    });
    await act(() => new Promise((resolve) => setTimeout(resolve, 50)));
    page2Hold = undefined;
    slow = true;

    scan('A-01-08');
    await waitFor(() => expect(release).not.toBeNull());
    await act(async () => {
      openPage2();
      await refetched;
    });
    slowList = true;
    slow = false;
    release!();
    expect(
      await screen.findByText(/A-01-08에 30개 올렸어요/)
    ).toBeInTheDocument();
    await settled();

    press('F9');
    await act(async () => {});
    press('F9');

    expect(
      await screen.findByText('A-01-08의 30개를 입고존으로 돌렸어요')
    ).toBeInTheDocument();
    expect(countOf('실크모')).toBe('0 / 30');
  });
});
