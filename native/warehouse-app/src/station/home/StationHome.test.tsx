import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import {
  renderStation,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { StationHome } from './StationHome';

const now = new Date().toISOString();
const responses: Array<[RegExp, unknown]> = [
  [
    /^\/outbound-batches\/v2\?/,
    [
      {
        id: 'b1',
        batchNumber: 'OB-1001',
        name: '',
        status: 'picking',
        totalItems: 4,
        totalQty: 4,
        startedAt: now,
        withdrawingItems: 0,
        createdAt: now,
      },
      {
        id: 'b2',
        batchNumber: 'OB-1002',
        name: '',
        status: 'canceled',
        totalItems: 1,
        totalQty: 1,
        startedAt: null,
        withdrawingItems: 0,
        createdAt: now,
      },
    ],
  ],
  [
    /^\/outbound-batches\/b1\/work-items$/,
    [
      { id: '1', shipmentId: 's1', status: 'completed' },
      { id: '2', shipmentId: 's2', status: 'queued' },
      { id: '3', shipmentId: 's3', status: 'queued' },
      { id: '4', shipmentId: 's4', status: 'completed' },
    ],
  ],
  [
    /^\/outbound-batches\/b1\/waybill-label-states$/,
    [{ shipmentId: 's2', cancelPending: true }],
  ],
  [
    /^\/outbound-refills\/pending/,
    [{ shipmentId: 's3', trackingNo: null, recipientMasked: '', items: [] }],
  ],
  [
    /^\/inventory\/expected-arrivals/,
    {
      warehouseId: 'w',
      totalDocuments: 1,
      totalOutstandingQuantity: 7,
      arrivals: [
        {
          source: 'purchase_order',
          documentId: 'po-9',
          type: 'domestic',
          supplier: { id: 'v', name: '미곤상사' },
          expectedDate: '2026-12-15',
          totalOutstandingQuantity: 7,
          lines: [],
        },
      ],
    },
  ],
  [
    /^\/inbound\/putaway\/pending/,
    {
      total: 2,
      truncated: false,
      items: [
        {
          lineId: 'l1',
          skuId: 'k1',
          skuName: '퍼마블렌드 브라운',
          skuCode: 'PB',
          pendingQty: 3,
          usualLocationCode: 'A-01-02',
          receivedAt: now,
        },
        {
          lineId: 'l2',
          skuId: 'k1',
          skuName: '퍼마블렌드 브라운',
          skuCode: 'PB',
          pendingQty: 2,
          usualLocationCode: null,
          receivedAt: now,
        },
      ],
    },
  ],
  [/^\/inbound\/putaway\/today/, { items: [] }],
  [/^\/inbound\/receipts\?/, { total: 5, serverTime: now, items: [] }],
  [
    /^\/admin\/customer-return-receiving/,
    { total: 2, items: [{ stage: 'awaiting' }, { stage: 'ready' }] },
  ],
  [
    /^\/return-bins\/mine/,
    { id: null, barcode: 'RB', warehouseId: 'w', items: [{ skuId: 'k' }] },
  ],
];

function setup(overrides: Array<[RegExp, unknown]> = [], handheld = false) {
  const client: ApiClient = {
    request: (async (o: { path: string }) => {
      const hit = [...overrides, ...responses].find(([re]) => re.test(o.path));
      if (!hit) throw new Error(`${o.path} → 404`);

      return hit[1];
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;

  return renderStation(() => <StationHome handheld={handheld} />, {
    runtime,
    prefs: stationPrefs(),
    path: '/',
  });
}

it('오늘 배치로 출고 현황을 내고, 취소된 배치는 빼고, 배치 보기는 그 배치를 골라 배치 현황으로 간다', async () => {
  const { router } = setup();
  const out = await screen.findByRole('region', { name: '출고 현황' });
  expect(await within(out).findByText('50%')).toBeInTheDocument();
  expect(within(out).getByText('남은 출고').nextSibling).toHaveTextContent(
    '2 건'
  );
  expect(within(out).getByText('검수 대기').nextSibling).toHaveTextContent(
    '2 건'
  );
  expect(
    within(out).getByText('결품 · 보충 대기').nextSibling
  ).toHaveTextContent('1 건');
  expect(await within(out).findByText('취소 대기')).toBeInTheDocument();
  expect(within(out).getByText('취소 대기').nextSibling).toHaveTextContent(
    '1 건'
  );

  const batches = screen.getByRole('region', { name: '검수할 배치' });
  expect(within(batches).getByText('OB-1001')).toBeInTheDocument();
  expect(within(batches).queryByText('OB-1002')).toBeNull();
  await userEvent.click(
    within(batches).getByRole('button', { name: '배치 보기' })
  );
  expect(router.state.location.pathname).toBe('/outbound/batches');
  expect(router.state.location.state.batchId).toBe('b1');
});

it('입고·적치·반품 숫자를 각 API 에서 낸다', async () => {
  setup();
  const inbound = await screen.findByRole('region', { name: '입고 현황' });
  expect(await within(inbound).findByText('미곤상사')).toBeInTheDocument();
  expect(
    within(inbound).getByText('도착 예정 발주').nextSibling
  ).toHaveTextContent('1 건');
  expect(within(inbound).getByText('오늘 입고').nextSibling).toHaveTextContent(
    '5 건'
  );
  expect(within(inbound).getByText('적치 대기').nextSibling).toHaveTextContent(
    '5 개'
  );
  expect(
    within(inbound).getByText('적치 대기 상품').nextSibling
  ).toHaveTextContent('1 종');
  expect(
    within(inbound).getByRole('link', { name: '입고검수' })
  ).toHaveAttribute('href', '/inbound/purchase-orders/po-9');

  const ret = screen.getByRole('region', { name: '반품 현황' });
  expect(within(ret).getByText('도착 대기').nextSibling).toHaveTextContent(
    '1 건'
  );
  expect(within(ret).getByText('검수 대기').nextSibling).toHaveTextContent(
    '1 건'
  );
  expect(await within(ret).findByText('선반 복귀 대기')).toBeInTheDocument();
  expect(within(ret).getByText('선반 복귀 대기').nextSibling).toHaveTextContent(
    '1 건'
  );

  const put = screen.getByRole('region', { name: '적치 대기 상품' });
  expect(
    within(put).getAllByRole('link', { name: /적치하기/ })[0]
  ).toHaveAttribute('href', '/putaway');
});

it('목록이 잘려 온 반품·적치 숫자는 + 를 붙이고, 끝난 배치는 배치 보기를 못 누른다', async () => {
  setup([
    [
      /^\/admin\/customer-return-receiving/,
      { total: 150, items: [{ stage: 'awaiting' }, { stage: 'ready' }] },
    ],
    [
      /^\/inbound\/putaway\/pending/,
      {
        total: 1,
        truncated: true,
        items: [
          {
            lineId: 'l1',
            skuId: 'k1',
            skuName: '퍼마',
            skuCode: 'PB',
            pendingQty: 3,
            receivedAt: now,
          },
        ],
      },
    ],
    [
      /^\/outbound-batches\/v2\?/,
      [
        {
          id: 'b1',
          batchNumber: 'OB-1001',
          name: '',
          status: 'completed',
          totalItems: 1,
          totalQty: 1,
          startedAt: now,
          withdrawingItems: 0,
          createdAt: now,
        },
      ],
    ],
  ]);
  const ret = await screen.findByRole('region', { name: '반품 현황' });
  expect(await within(ret).findAllByText('1+')).toHaveLength(2);
  const inbound = screen.getByRole('region', { name: '입고 현황' });
  expect(await within(inbound).findByText('3+')).toBeInTheDocument();
  const batches = screen.getByRole('region', { name: '검수할 배치' });
  expect(
    await within(batches).findByRole('button', { name: '배치 보기' })
  ).toBeDisabled();
});

it('핸디에서는 스테이션에서만 하는 반품 처리·배치 보기로 보내지 않는다', async () => {
  setup([], true);
  const ret = await screen.findByRole('region', { name: '반품 현황' });
  expect(within(ret).getByText('도착 대기').closest('a')).toBeNull();
  expect(within(ret).getByText('검수 대기').closest('a')).toBeNull();
  const batches = await screen.findByRole('region', { name: '검수할 배치' });
  expect(
    within(batches).queryByRole('button', { name: '배치 보기' })
  ).toBeNull();
});
