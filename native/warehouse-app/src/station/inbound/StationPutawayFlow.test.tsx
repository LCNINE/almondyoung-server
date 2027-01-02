import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { act } from '@testing-library/react';
import { ApiError, type ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type { PutawayTarget } from '../../domains/inbound/types';
import {
  press,
  renderStation,
  scan,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { StationPutawayFlow } from './StationPutawayFlow';

const SHELVES = [
  { id: 'loc-usual', code: 'A-03-02', isActive: true, isSystem: false },
  { id: 'loc-other', code: 'B-11-04', isActive: true, isSystem: false },
];

const TARGET: PutawayTarget = {
  lineId: 'l-1',
  skuId: 's1',
  source: 'direct',
  skuName: '퍼마블렌드 브라운',
  skuCode: 'PB-15',
  pendingQty: 5,
  originLocationCode: '입고존',
  originLocationId: 'loc-origin',
};

interface Call {
  path: string;
  method?: string;
  body?: Record<string, unknown>;
}

interface Hooks {
  lookup?: (search: string) => Promise<void>;
  putaway?: () => Promise<void>;
  noUsual?: boolean;
}

function setup(hooks: Hooks = {}, layout: 'station' | 'handheld' = 'station') {
  const calls: Call[] = [];
  let pending = TARGET.pendingQty;
  const onFinished = vi.fn();
  const onClose = vi.fn();
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.startsWith('/inbound/lines/l-1/state'))
        return {
          lineId: 'l-1',
          receiptId: 'r-1',
          warehouseId: 'w-1',
          source: 'direct',
          receiptStatus: 'posted',
          skuId: 's1',
          skuCode: 'PB-15',
          skuName: '퍼마블렌드 브라운',
          originLocationId: 'loc-origin',
          originLocationCode: '입고존',
          quantity: 5,
          putawayFromOriginQty: 5 - pending,
          canceledQty: 0,
          returnedQty: 0,
          pendingQty: pending,
          canPutaway: pending > 0,
          putawayBlockReason: pending > 0 ? null : 'NOTHING_PENDING',
          canCancel: false,
          cancelBlockReason: 'ALREADY_PUTAWAY',
          usualLocationId: hooks.noUsual ? null : 'loc-usual',
          usualLocationCode: hooks.noUsual ? null : 'A-03-02',
          canRememberUsual: hooks.noUsual === true,
        };
      if (o.path.startsWith('/locations/warehouses/w-1')) {
        const search = new URLSearchParams(o.path.split('?')[1]).get('search');
        if (search) await hooks.lookup?.(search);
        const items = search
          ? SHELVES.filter((s) => s.code === search)
          : SHELVES;

        return { items, total: items.length };
      }
      if (o.path === '/inbound/putaway') {
        await hooks.putaway?.();
        pending -= Number(o.body?.quantity);

        return {
          success: true,
          usualShelfSet: o.body?.rememberAsUsual === true,
        };
      }
      if (o.path.startsWith('/inventory/stocks/sku/s1/warehouse/w-1'))
        return {
          summary: null,
          details: [
            {
              locationId: 'loc-usual',
              locationCode: 'A-03-02',
              stockState: 'ON_HAND',
              quantity: 40,
            },
          ],
        };
      if (o.path.startsWith('/inventory/stocks/history')) return [];
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  const view = renderStation(
    () => (
      <StationPutawayFlow
        target={TARGET}
        warehouseId="w-1"
        layout={layout}
        onClose={onClose}
        onFinished={onFinished}
      />
    ),
    { runtime, prefs: stationPrefs(), path: '/putaway' }
  );

  return {
    view,
    onFinished,
    onClose,
    putaways: () =>
      calls.filter((c) => c.path === '/inbound/putaway').map((c) => c.body),
  };
}

async function toShelfStep() {
  await screen.findByText('몇 개 올릴까요?');
  await userEvent.click(
    screen.getByRole('button', { name: '다음: 선반 찍기' })
  );
  await screen.findByText('선반 바코드를 찍으세요');
  await screen.findByText('평소 이 상품을 두는 선반');
}

describe('StationPutawayFlow', () => {
  it('평소 선반을 찍으면 바로 확인 단계로 가고, 찍음으로 적치한다', async () => {
    const { putaways, onFinished } = setup();
    await toShelfStep();

    scan('A-03-02');
    expect(
      await screen.findByText('평소 선반 · 찍어서 확인됨')
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'A-03-02에 5개 적치 완료' })
    );

    await waitFor(() =>
      expect(putaways()).toEqual([
        expect.objectContaining({
          lineId: 'l-1',
          toLocationId: 'loc-usual',
          quantity: 5,
          shelfInput: 'scan',
        }),
      ])
    );
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
  });

  it('다른 선반을 찍으면 평소 선반을 알려 주고, 여기에 올리기를 누르면 그 선반으로 간다', async () => {
    const { putaways } = setup();
    await toShelfStep();

    scan('B-11-04');
    expect(await screen.findByText(/평소 선반은/)).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: '여기에 올리기' })
    );
    expect(
      await screen.findByText('다른 선반 · 찍어서 확인됨')
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'B-11-04에 5개 적치 완료' })
    );

    await waitFor(() =>
      expect(putaways()).toEqual([
        expect.objectContaining({
          toLocationId: 'loc-other',
          shelfInput: 'scan',
        }),
      ])
    );
  });

  it('다른 선반에서 다시 찍기를 누르면 선반 찍기로 돌아간다', async () => {
    setup();
    await toShelfStep();

    scan('B-11-04');
    await userEvent.click(
      await screen.findByRole('button', { name: '다시 찍기' })
    );

    expect(screen.queryByText(/평소 선반은/)).toBeNull();
    expect(screen.getByText('선반 바코드를 찍으세요')).toBeInTheDocument();
  });

  it('선반 코드를 입력하면 입력함으로 적치한다', async () => {
    const { putaways } = setup();
    await toShelfStep();

    await userEvent.type(
      screen.getByRole('textbox', { name: '선반 코드 입력' }),
      'A-03-02{Enter}'
    );
    expect(await screen.findByText('평소 선반 · 입력함')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'A-03-02에 5개 적치 완료' })
    );

    await waitFor(() =>
      expect(putaways()).toEqual([
        expect.objectContaining({ shelfInput: 'typed' }),
      ])
    );
  });

  it('바코드가 안 찍히면 목록에서 골라 직접 고름으로 적치한다', async () => {
    const { putaways } = setup();
    await toShelfStep();

    await userEvent.click(
      screen.getByRole('button', { name: '바코드가 안 찍혀요' })
    );
    const list = await screen.findByRole('list', { name: '선반 목록' });
    await userEvent.click(
      await within(list).findByRole('button', { name: /B-11-04/ })
    );
    expect(await screen.findByText('직접 고름')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'B-11-04에 5개 적치 완료' })
    );

    await waitFor(() =>
      expect(putaways()).toEqual([
        expect.objectContaining({
          toLocationId: 'loc-other',
          shelfInput: 'picked',
        }),
      ])
    );
  });

  it('입고존 수량보다 크게 치면 최대치로 맞추고 알려 준다', async () => {
    setup();
    await screen.findByText('몇 개 올릴까요?');

    await userEvent.click(
      screen.getByRole('button', { name: '수량 직접 입력' })
    );
    await userEvent.click(screen.getByRole('button', { name: '9' }));
    await userEvent.click(screen.getByRole('button', { name: '9' }));
    await userEvent.click(screen.getByRole('button', { name: '완료' }));

    expect(screen.getByTestId('put-qty').textContent).toBe('5');
    expect(screen.getByText('최대 5개까지 올릴 수 있어요')).toBeInTheDocument();
  });

  it('나눠 올리면 남은 수량으로 1단계에 이어서 돌아온다', async () => {
    const { putaways, onFinished } = setup();
    await screen.findByText('몇 개 올릴까요?');
    for (let i = 0; i < 3; i += 1)
      await userEvent.click(screen.getByRole('button', { name: '하나 빼기' }));
    expect(screen.getByTestId('put-qty').textContent).toBe('2');
    await userEvent.click(
      screen.getByRole('button', { name: '다음: 선반 찍기' })
    );
    await screen.findByText('평소 이 상품을 두는 선반');
    scan('A-03-02');
    await userEvent.click(
      await screen.findByRole('button', { name: 'A-03-02에 2개 적치 완료' })
    );

    expect(
      await screen.findByText(/입고존에 3개 기다리고 있어요/)
    ).toBeInTheDocument();
    expect(screen.getByTestId('put-qty').textContent).toBe('3');
    expect(onFinished).not.toHaveBeenCalled();
    expect(putaways()).toHaveLength(1);
  });

  it('이전 단계 버튼으로 수량 단계로 돌아간다', async () => {
    setup();
    await toShelfStep();

    await userEvent.click(screen.getByRole('button', { name: '← 이전 단계' }));

    expect(screen.getByText('몇 개 올릴까요?')).toBeInTheDocument();
  });

  it('늦게 온 선반 찾기 응답은 그사이 목록에서 고른 선반을 덮지 않는다', async () => {
    let release = () => {};
    const { putaways } = setup({
      lookup: (search) =>
        search === 'A-03-02'
          ? new Promise<void>((resolve) => {
              release = resolve;
            })
          : Promise.resolve(),
    });
    await toShelfStep();

    scan('A-03-02');
    await userEvent.click(
      screen.getByRole('button', { name: '바코드가 안 찍혀요' })
    );
    const list = await screen.findByRole('list', { name: '선반 목록' });
    await userEvent.click(
      await within(list).findByRole('button', { name: /B-11-04/ })
    );
    await act(async () => release());

    expect(await screen.findByText('직접 고름')).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole('button', { name: 'B-11-04에 5개 적치 완료' })
    );
    await waitFor(() =>
      expect(putaways()).toEqual([
        expect.objectContaining({ toLocationId: 'loc-other' }),
      ])
    );
  });

  it('숫자와 Enter 를 빠르게 쳐도 친 숫자로 넘어간다', async () => {
    setup();
    await screen.findByText('몇 개 올릴까요?');
    await userEvent.click(
      screen.getByRole('button', { name: '수량 직접 입력' })
    );

    press('2');
    press('Enter');

    expect(
      await screen.findByText('찍은 선반에 2개가 올라가요')
    ).toBeInTheDocument();
  });

  it('최대치로 맞춘 뒤 바로 다음 단계로 가도 알림이 남는다', async () => {
    setup();
    await screen.findByText('몇 개 올릴까요?');
    await userEvent.click(
      screen.getByRole('button', { name: '수량 직접 입력' })
    );
    await userEvent.click(screen.getByRole('button', { name: '9' }));
    await userEvent.click(screen.getByRole('button', { name: '9' }));

    await userEvent.click(
      screen.getByRole('button', { name: '다음: 선반 찍기' })
    );

    expect(screen.getByText('찍은 선반에 5개가 올라가요')).toBeInTheDocument();
    expect(screen.getByText('최대 5개까지 올릴 수 있어요')).toBeInTheDocument();
  });

  it('거절된 적치를 다시 누르면 새 요청으로 보낸다', async () => {
    let first = true;
    const { putaways } = setup({
      putaway: async () => {
        if (!first) return;
        first = false;
        throw new ApiError('POST /inbound/putaway → 409', 409, 'CONFLICT');
      },
    });
    await toShelfStep();
    scan('A-03-02');
    const confirm = await screen.findByRole('button', {
      name: 'A-03-02에 5개 적치 완료',
    });

    await userEvent.click(confirm);
    await waitFor(() => expect(putaways()).toHaveLength(1));
    await waitFor(() =>
      expect(
        screen.getByRole('button', { name: 'A-03-02에 5개 적치 완료' })
      ).toBeEnabled()
    );
    await userEvent.click(
      screen.getByRole('button', { name: 'A-03-02에 5개 적치 완료' })
    );

    await waitFor(() => expect(putaways()).toHaveLength(2));
    const [a, b] = putaways();
    expect(a?.idempotencyKey).not.toBe(b?.idempotencyKey);
  });
});

describe('StationPutawayFlow 핸디', () => {
  it('옆 패널 없이 상품과 입고존 대기를 위에 보이고, 목록으로 돌아가는 버튼이 있다', async () => {
    const { onClose, putaways, onFinished } = setup({}, 'handheld');
    await screen.findByText('몇 개 올릴까요?');
    expect(screen.queryByText('이 상품 최근 기록')).toBeNull();
    expect(screen.getByText('입고존 대기')).toBeInTheDocument();

    await userEvent.click(
      screen.getByRole('button', { name: '다음: 선반 찍기' })
    );
    await screen.findByText('평소 이 상품을 두는 선반');
    await userEvent.click(
      screen.getByRole('button', { name: '바코드가 안 찍혀요' })
    );
    await userEvent.click(
      within(await screen.findByRole('list', { name: '선반 목록' })).getByRole(
        'button',
        { name: /A-03-02/ }
      )
    );
    await userEvent.click(
      await screen.findByRole('button', { name: 'A-03-02에 5개 적치 완료' })
    );
    await waitFor(() => expect(onFinished).toHaveBeenCalled());
    expect(putaways()).toHaveLength(1);

    await userEvent.click(
      screen.getByRole('button', { name: /적치 목록으로/ })
    );
    expect(onClose).toHaveBeenCalled();
  });
});

describe('StationPutawayFlow 리뷰 보완', () => {
  it('평소 선반이 없는 상품은 확인 단계에서 평소 선반으로 정하기가 켜져 있고, 그대로 보내면 기억한다', async () => {
    const { putaways, onFinished } = setup({ noUsual: true });
    await screen.findByText('몇 개 올릴까요?');
    await userEvent.click(
      screen.getByRole('button', { name: '다음: 선반 찍기' })
    );
    await userEvent.click(
      await screen.findByRole('button', { name: '바코드가 안 찍혀요' })
    );
    await userEvent.click(
      within(await screen.findByRole('list', { name: '선반 목록' })).getByRole(
        'button',
        { name: /B-11-04/ }
      )
    );

    expect(
      await screen.findByRole('checkbox', { name: /평소 선반으로 정하기/ })
    ).toBeChecked();
    await userEvent.click(
      screen.getByRole('button', { name: 'B-11-04에 5개 적치 완료' })
    );

    await waitFor(() =>
      expect(onFinished).toHaveBeenCalledWith(
        expect.stringContaining('평소 선반으로 정했어요')
      )
    );
    expect(putaways()[0]).toMatchObject({ rememberAsUsual: true });
  });

  it('보내는 중에 화면을 닫으면 늦게 온 성공이 다음 작업을 닫지 않는다', async () => {
    let release!: () => void;
    const hold = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { view, onFinished, putaways } = setup({ putaway: () => hold });
    const putawaysSent = () => putaways().length;
    await screen.findByText('몇 개 올릴까요?');
    await userEvent.click(
      screen.getByRole('button', { name: '다음: 선반 찍기' })
    );
    await screen.findByText('평소 이 상품을 두는 선반');
    scan('A-03-02');
    await userEvent.click(
      await screen.findByRole('button', { name: 'A-03-02에 5개 적치 완료' })
    );

    view.unmount();
    await act(async () => {
      release();
      await hold;
      await new Promise((resolve) => setTimeout(resolve, 200));
    });

    expect(putawaysSent()).toBe(1);
    expect(onFinished).not.toHaveBeenCalled();
  });
});
