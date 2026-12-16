import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import type {
  ExpectedArrivalsResult,
  PurchaseOrderArrival,
} from '../../domains/inbound/types';
import {
  press,
  renderStation,
  scan,
  stationPrefs,
  typeHuman,
} from '../outbound/__fixtures__/renderStation';
import { PoInspectionScreen } from './PoInspectionScreen';

vi.mock('../../domains/inbound/saveFeedback', () => ({
  playInboundSaved: vi.fn(),
  playInboundSaveFailed: vi.fn(),
  primeInboundSaveSound: vi.fn(),
}));

const ARRIVALS: ExpectedArrivalsResult = {
  warehouseId: 'w-1',
  totalDocuments: 1,
  totalOutstandingQuantity: 15,
  arrivals: [
    {
      source: 'purchase_order',
      documentId: 'po-1',
      type: 'domestic',
      supplier: { id: 'sup-1', name: '르아리컴퍼니' },
      expectedDate: null,
      totalOutstandingQuantity: 15,
      lines: [
        {
          skuId: 's1',
          skuName: '립스틱',
          skuCode: 'LIP-1',
          orderedQty: 10,
          receivedQty: 0,
          outstandingQty: 10,
          expectedArrival: null,
        },
        {
          skuId: 's2',
          skuName: '면봉',
          skuCode: 'SWAB-1',
          orderedQty: 5,
          receivedQty: 0,
          outstandingQty: 5,
          expectedArrival: null,
        },
      ],
    },
  ],
};

const SKUS: Record<string, unknown[]> = {
  '8801': [
    {
      id: 's1',
      code: 'LIP-1',
      name: '립스틱',
      currentStock: 0,
      safetyStock: 0,
      barcodes: [],
    },
  ],
  '8802': [
    {
      id: 's2',
      code: 'SWAB-1',
      name: '면봉',
      currentStock: 0,
      safetyStock: 0,
      barcodes: [],
    },
  ],
  '7777': [
    {
      id: 'other',
      code: 'X',
      name: '다른 것',
      currentStock: 0,
      safetyStock: 0,
      barcodes: [],
    },
  ],
};

interface Call {
  path: string;
  method?: string;
  body?: unknown;
}

interface Hooks {
  arrivals?: () => ExpectedArrivalsResult;
  lookup?: (code: string) => Promise<unknown[]>;
  inspect?: () => Promise<void>;
}

async function setup(
  hooks: Hooks = {},
  layout: 'station' | 'handheld' = 'station'
) {
  const calls: Call[] = [];
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path.startsWith('/inventory/expected-arrivals'))
        return hooks.arrivals?.() ?? ARRIVALS;
      if (o.path.startsWith('/inventory/skus?barcode=')) {
        const code = o.path.split('=')[1];

        return hooks.lookup ? hooks.lookup(code) : (SKUS[code] ?? []);
      }
      if (o.path === '/purchase-orders/po-1/inspections') {
        await hooks.inspect?.();
        const lines = (
          o.body as { lines: { skuId: string; countedQty: number }[] }
        ).lines;
        return {
          inspectionId: 'i-1',
          poId: 'po-1',
          receiptId: 'r-1',
          extraReceiptId: null,
          lines: lines.map((line) => ({
            skuId: line.skuId,
            receivedQty: Math.min(line.countedQty, 10),
            extraQty: 0,
            discrepancy: null,
          })),
        };
      }
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  const prefs = stationPrefs();
  const mount = () =>
    renderStation(() => <PoInspectionScreen poId="po-1" layout={layout} />, {
      runtime,
      prefs,
      path: '/inbound',
    });
  const view = mount();
  await screen.findByText('립스틱');

  return {
    calls,
    view,
    mount,
    inspections: () =>
      calls.filter((call) => call.path === '/purchase-orders/po-1/inspections'),
  };
}

const row = (name: string) =>
  screen.getByRole('row', { name: new RegExp(name) });

describe('PoInspectionScreen', () => {
  it('찍으면 예정 수량이 채워진 수량 칸이 열리고 Enter 만 누르면 예정 그대로 확인한다', async () => {
    await setup();
    expect(screen.getByText('남은 수량')).toBeInTheDocument();

    scan('8801');
    const panel = await screen.findByRole('region', { name: '립스틱 수량' });
    expect(within(panel).getByText('몇 개 들어왔나요?')).toBeInTheDocument();
    expect(within(panel).getByTestId('count-value').textContent).toBe('10');

    await typeHuman(['Enter']);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '립스틱 수량' })).toBeNull()
    );
    expect(within(row('립스틱')).getByText('맞음')).toBeInTheDocument();
    expect(screen.getByText('1 / 2종 확인')).toBeInTheDocument();
  });

  it('키보드로 친 숫자로 확인하고, 다시 찍으면 그 수량으로 열린다. Esc 는 닫기만 한다', async () => {
    await setup();
    scan('8801');
    await screen.findByRole('region', { name: '립스틱 수량' });
    await typeHuman(['7', 'Enter']);
    await waitFor(() =>
      expect(within(row('립스틱')).getByText('3개 부족')).toBeInTheDocument()
    );

    scan('8801');
    const panel = await screen.findByRole('region', { name: '립스틱 수량' });
    expect(within(panel).getByTestId('count-value').textContent).toBe('7');
    await typeHuman(['9', 'Escape']);
    await waitFor(() =>
      expect(screen.queryByRole('region', { name: '립스틱 수량' })).toBeNull()
    );
    expect(within(row('립스틱')).getByText('3개 부족')).toBeInTheDocument();
  });

  it('발주에 없는 바코드는 경고만 띄운다', async () => {
    await setup();
    scan('7777');
    expect(
      await screen.findByText('이 발주에 없는 상품이에요')
    ).toBeInTheDocument();
    expect(screen.queryByRole('region', { name: /수량$/ })).toBeNull();
  });

  it('바코드 없는 상품은 줄을 눌러 같은 수량 칸을 연다', async () => {
    await setup();
    await userEvent.click(row('면봉'));
    const panel = await screen.findByRole('region', { name: '면봉 수량' });
    await userEvent.click(within(panel).getByRole('button', { name: '0개' }));
    await userEvent.click(
      within(panel).getByRole('button', { name: '0개 확인' })
    );
    await waitFor(() =>
      expect(within(row('면봉')).getByText('5개 부족')).toBeInTheDocument()
    );
  });

  it('미확인이 남으면 그래도 끝내기로 차이 확인에 가고, 사유를 다 골라야 확정 요청을 보낸다', async () => {
    const { inspections } = await setup();
    scan('8801');
    await screen.findByRole('region', { name: '립스틱 수량' });
    await typeHuman(['1', '2', 'Enter']);
    await waitFor(() =>
      expect(within(row('립스틱')).getByText('2개 초과')).toBeInTheDocument()
    );

    await userEvent.click(
      screen.getByRole('button', {
        name: '확인 안 한 상품 1종 · 그래도 끝내기',
      })
    );
    expect(
      await screen.findByText('예정과 다른 상품이 있어요')
    ).toBeInTheDocument();
    expect(screen.queryByText(/발주처에 그대로 전달/)).toBeNull();

    const confirm = screen.getByRole('button', {
      name: '이유를 모두 골라 주세요',
    });
    expect(confirm).toBeDisabled();
    await userEvent.click(
      within(screen.getByRole('group', { name: '립스틱' })).getByRole(
        'button',
        { name: '더 왔어요' }
      )
    );
    await userEvent.click(
      within(screen.getByRole('group', { name: '면봉' })).getByRole('button', {
        name: '나중에 와요',
      })
    );
    await userEvent.click(
      await screen.findByRole('button', { name: '이대로 입고 확정' })
    );

    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
    expect(inspections()).toHaveLength(1);
    expect(inspections()[0].body).toMatchObject({
      warehouseId: 'w-1',
      lines: [
        { skuId: 's1', countedQty: 12, reason: 'extra' },
        { skuId: 's2', countedQty: 0, reason: 'later' },
      ],
    });
  });

  it('모두 맞으면 검수 완료 한 번으로 확정한다', async () => {
    const { inspections } = await setup();
    scan('8801');
    await screen.findByRole('region', { name: '립스틱 수량' });
    press('Enter');
    await waitFor(() =>
      expect(within(row('립스틱')).getByText('맞음')).toBeInTheDocument()
    );
    scan('8802');
    await screen.findByRole('region', { name: '면봉 수량' });
    await typeHuman(['Enter']);
    await waitFor(() =>
      expect(screen.getByText('모두 맞아요')).toBeInTheDocument()
    );

    await userEvent.click(screen.getByRole('button', { name: '검수 완료' }));
    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
    expect(inspections()[0].body).toMatchObject({
      lines: [
        { skuId: 's1', countedQty: 10 },
        { skuId: 's2', countedQty: 5 },
      ],
    });
  });

  it('숫자 바로 뒤에 Enter 를 빨리 눌러도 친 숫자로 확인한다', async () => {
    await setup();
    scan('8801');
    await screen.findByRole('region', { name: '립스틱 수량' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 70));
    });
    press('7');
    press('Enter');

    await waitFor(() =>
      expect(within(row('립스틱')).getByText('3개 부족')).toBeInTheDocument()
    );
  });

  it('늦게 온 바코드 조회는 그사이 고친 수량으로 칸을 연다', async () => {
    let answer: (value: unknown[]) => void = () => {};
    await setup({
      lookup: (code) =>
        code === '8801'
          ? new Promise((resolve) => {
              answer = resolve;
            })
          : Promise.resolve([]),
    });
    scan('8801');
    await userEvent.click(row('립스틱'));
    const panel = await screen.findByRole('region', { name: '립스틱 수량' });
    await userEvent.click(within(panel).getByRole('button', { name: '0개' }));
    await userEvent.click(
      within(panel).getByRole('button', { name: '0개 확인' })
    );
    await waitFor(() =>
      expect(within(row('립스틱')).getByText('10개 부족')).toBeInTheDocument()
    );

    await act(async () => answer(SKUS['8801']));
    const reopened = await screen.findByRole('region', { name: '립스틱 수량' });
    expect(within(reopened).getByTestId('count-value').textContent).toBe('0');
  });

  it('확정을 보낸 뒤 앱이 다시 켜지면 발주 목록이 바뀌어도 처음 보낸 내용 그대로 다시 맞춘다', async () => {
    let release: () => void = () => {};
    let served = ARRIVALS;
    const { inspections, view, mount } = await setup({
      arrivals: () => served,
      inspect: () =>
        new Promise((resolve) => {
          release = resolve;
        }),
    });
    scan('8801');
    await screen.findByRole('region', { name: '립스틱 수량' });
    await typeHuman(['Enter']);
    await userEvent.click(
      await screen.findByRole('button', {
        name: '확인 안 한 상품 1종 · 그래도 끝내기',
      })
    );
    await userEvent.click(
      within(await screen.findByRole('group', { name: '면봉' })).getByRole(
        'button',
        { name: '나중에 와요' }
      )
    );
    await userEvent.click(
      await screen.findByRole('button', { name: '이대로 입고 확정' })
    );
    await waitFor(() => expect(inspections()).toHaveLength(1));

    view.unmount();
    served = {
      ...ARRIVALS,
      arrivals: [
        {
          ...(ARRIVALS.arrivals[0] as PurchaseOrderArrival),
          lines: [(ARRIVALS.arrivals[0] as PurchaseOrderArrival).lines[1]],
        },
      ],
    };
    mount();
    await act(async () => release());

    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
    expect(inspections()).toHaveLength(1);
  });
});

describe('PoInspectionScreen 핸디', () => {
  const card = (name: string) => screen.getByRole('button', { name });

  it('상품은 카드로 보이고, 찍으면 아래 수량 창이 지금까지 확인한 수와 함께 열린다', async () => {
    await setup({}, 'handheld');
    expect(screen.queryByRole('table')).toBeNull();
    expect(within(card('립스틱')).getByText('LIP-1')).toBeInTheDocument();

    scan('8801');
    const sheet = await screen.findByRole('dialog', { name: '립스틱 수량' });
    expect(
      within(sheet).getByText('예정 10개 · 지금까지 0개 확인')
    ).toBeInTheDocument();
    await userEvent.click(within(sheet).getByRole('button', { name: '0개' }));
    await userEvent.click(
      await within(sheet).findByRole('button', { name: '0개 확인' })
    );

    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() =>
      expect(within(card('립스틱')).getByText('10개 부족')).toBeInTheDocument()
    );
  });

  it('바코드 없는 상품은 카드를 눌러 확인하고, 모두 맞으면 검수 완료 한 번으로 확정한다', async () => {
    const { inspections } = await setup({}, 'handheld');
    await userEvent.click(card('면봉'));
    const sheet = await screen.findByRole('dialog', { name: '면봉 수량' });
    await userEvent.click(
      within(sheet).getByRole('button', { name: '5개 확인' })
    );
    await waitFor(() =>
      expect(within(card('면봉')).getByText('맞음')).toBeInTheDocument()
    );

    scan('8801');
    await screen.findByRole('dialog', { name: '립스틱 수량' });
    await typeHuman(['Enter']);
    await waitFor(() =>
      expect(screen.getByText('모두 맞아요')).toBeInTheDocument()
    );

    await userEvent.click(screen.getByRole('button', { name: '검수 완료' }));
    expect(await screen.findByText('입고 검수 완료')).toBeInTheDocument();
    expect(inspections()).toHaveLength(1);
  });

  it('수량 창이 열려 있는 동안 뒤의 상품 카드는 누를 수 없다', async () => {
    await setup({}, 'handheld');
    await userEvent.click(card('면봉'));
    await screen.findByRole('dialog', { name: '면봉 수량' });

    expect(card('립스틱').closest('[inert]')).not.toBeNull();
  });
});
