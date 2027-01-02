import { screen, within } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import {
  renderStation,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { InboundHome } from './InboundHome';

const now = new Date().toISOString();
const responses: Array<[RegExp, unknown]> = [
  [
    /^\/inventory\/expected-arrivals/,
    {
      warehouseId: 'w',
      totalDocuments: 2,
      totalOutstandingQuantity: 9,
      arrivals: [
        {
          source: 'purchase_order',
          documentId: 'po-12345678-x',
          type: 'domestic',
          supplier: { id: 'v', name: '미곤상사' },
          expectedDate: '2026-12-15',
          totalOutstandingQuantity: 7,
          lines: [
            {
              skuId: 'a',
              skuName: '퍼마블렌드 브라운',
              skuCode: 'A',
              orderedQty: 5,
              receivedQty: 0,
              outstandingQty: 5,
              expectedArrival: null,
            },
            {
              skuId: 'b',
              skuName: '니들',
              skuCode: 'B',
              orderedQty: 2,
              receivedQty: 2,
              outstandingQty: 0,
              expectedArrival: null,
            },
          ],
        },
        {
          source: 'inbound_shipment',
          documentId: 'sh-1',
          name: '광저우 12차',
          expectedDate: null,
          totalOutstandingQuantity: 2,
          receivedBoxes: 1,
          stockBoxes: 3,
        },
      ],
    },
  ],
  [
    /^\/inbound\/putaway\/pending/,
    {
      total: 1,
      truncated: false,
      items: [
        {
          lineId: 'l1',
          skuId: 'a',
          skuName: '아이패치',
          skuCode: 'A',
          pendingQty: 4,
          usualLocationCode: 'A-01-02',
          receivedAt: now,
        },
      ],
    },
  ],
  [/^\/inbound\/putaway\/today/, { items: [] }],
  [
    /^\/inbound\/receipts\?/,
    {
      total: 1,
      serverTime: now,
      items: [
        {
          id: 'r1',
          warehouseId: 'w-1',
          method: 'quick',
          occurredAt: now,
          status: 'posted',
          totalQuantity: 6,
          actorId: null,
          lines: [
            {
              id: 'rl1',
              skuId: 's1',
              skuCode: 'S1',
              skuName: '샴푸',
              quantity: 4,
              source: 'direct',
              originLocationCode: null,
              canceledQty: 0,
              returnedQty: 0,
              putawayFromOriginQty: 0,
              canCancel: true,
              cancelBlockReason: null,
              inboundShipmentBox: null,
            },
            {
              id: 'rl2',
              skuId: 's2',
              skuCode: 'S2',
              skuName: '린스',
              quantity: 2,
              source: 'direct',
              originLocationCode: null,
              canceledQty: 0,
              returnedQty: 0,
              putawayFromOriginQty: 0,
              canCancel: true,
              cancelBlockReason: null,
              inboundShipmentBox: null,
            },
          ],
        },
      ],
    },
  ],
];

it('발주·선적 카드, 적치 대기, 오늘 입고 기록을 보인다', async () => {
  const client: ApiClient = {
    request: (async (o: { path: string }) => {
      const hit = responses.find(([re]) => re.test(o.path));
      if (!hit) throw new Error(`${o.path} → 404`);

      return hit[1];
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;
  renderStation(() => <InboundHome />, {
    runtime,
    prefs: stationPrefs(),
    path: '/inbound',
  });

  expect(
    await screen.findByRole('link', { name: '간편 입고하기' })
  ).toHaveAttribute('href', '/inbound/quick');
  const po = await screen.findByLabelText('발주 po-12345678-x');
  expect(within(po).getByText('미곤상사')).toBeInTheDocument();
  expect(within(po).getByText('외 1종 · 7개')).toBeInTheDocument();
  expect(within(po).getByRole('link', { name: /입고검수/ })).toHaveAttribute(
    'href',
    '/inbound/purchase-orders/po-12345678-x'
  );
  expect(within(po).getByText('미검수 1종')).toBeInTheDocument();
  const sh = screen.getByLabelText('선적 광저우 12차');
  expect(within(sh).getByRole('link', { name: '상자 입고' })).toHaveAttribute(
    'href',
    '/inbound/boxes'
  );
  const put = await screen.findByRole('region', { name: '적치 대기' });
  expect(within(put).getByText('아이패치')).toBeInTheDocument();
  const log = screen.getByRole('region', { name: '오늘 입고 기록' });
  expect(await within(log).findByText('샴푸 외 1종 6개')).toBeInTheDocument();
});
