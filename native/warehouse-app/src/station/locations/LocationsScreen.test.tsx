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
import { LocationsScreen } from './LocationsScreen';

const SHELVES = {
  warehouseId: 'w-1',
  items: [
    {
      locationId: 'l-1',
      locationCode: 'A-01',
      locationName: null,
      isActive: true,
      skuCount: 3,
      quantity: 12,
      skuNames: ['젤 패드', '니들', '펜슬'],
    },
    {
      locationId: 'l-2',
      locationCode: 'A-02',
      locationName: 'A 2칸',
      isActive: false,
      skuCount: 0,
      quantity: 0,
      skuNames: [],
    },
  ],
};

function setup(shelves: () => unknown = () => SHELVES) {
  const client: ApiClient = {
    request: (async (o: { path: string }) => {
      if (o.path === '/inventory/stocks/shelves?warehouseId=w-1')
        return shelves();
      if (o.path === '/inventory/stocks/location/l-1')
        return {
          locationId: 'l-1',
          locationCode: 'A-01',
          warehouseId: 'w-1',
          items: [
            {
              skuId: 's-1',
              skuCode: 'GP-050',
              skuName: '젤 패드',
              stockState: 'ON_HAND',
              quantity: 10,
              inboundPendingQty: 0,
              generallyMovableQty: 10,
            },
            {
              skuId: 's-1',
              skuCode: 'GP-050',
              skuName: '젤 패드',
              stockState: 'DEFECTIVE',
              quantity: 2,
              inboundPendingQty: 0,
              generallyMovableQty: 0,
            },
          ],
        };
      if (o.path === '/inventory/stocks/location/l-1/history?limit=20')
        return {
          locationId: 'l-1',
          items: [
            {
              eventId: 'e-2',
              occurredAt: '2026-12-14T03:00:00.000Z',
              transitionType: 'MOVE',
              skuName: '젤 패드',
              quantity: -2,
              reversal: false,
            },
            {
              eventId: 'e-3',
              occurredAt: '2026-12-14T02:00:00.000Z',
              transitionType: 'ADJUST_DOWN',
              skuName: '젤 패드',
              quantity: -1,
              reversal: true,
            },
            {
              eventId: 'e-1',
              occurredAt: '2026-12-14T01:00:00.000Z',
              transitionType: 'RECEIVE',
              skuName: '젤 패드',
              quantity: 12,
              reversal: false,
            },
          ],
        };
      throw new Error(`${o.path} → 404`);
    }) as unknown as ApiClient['request'],
  };
  const runtime = createTestWorkRuntime(client) as unknown as WorkRuntime;

  return renderStation(() => <LocationsScreen />, {
    runtime,
    prefs: stationPrefs(),
    path: '/locations',
  });
}

it('선반 수·사용 중·빈 선반·보관 수량과 선반마다 들어 있는 상품을 보인다', async () => {
  setup();
  expect(await screen.findByText('젤 패드 외 2종')).toBeInTheDocument();
  expect(screen.getByLabelText('전체 선반')).toHaveTextContent('2');
  expect(screen.getByLabelText('사용 중')).toHaveTextContent('1');
  expect(screen.getByLabelText('빈 선반')).toHaveTextContent('1');
  expect(screen.getByLabelText('보관 수량')).toHaveTextContent('12');
  const list = screen.getByRole('region', { name: '선반 목록' });
  expect(within(list).getByText('젤 패드 외 2종')).toBeInTheDocument();
  expect(within(list).getByText('A 2칸')).toBeInTheDocument();
  expect(within(list).getByText('비어 있음')).toBeInTheDocument();
  expect(within(list).getByText('사용 중지')).toBeInTheDocument();
});

it('검색하면 선반 코드·이름과 첫 상품이 아닌 상품 이름으로도 거른다', async () => {
  setup();
  const user = userEvent.setup();
  await user.type(
    await screen.findByRole('textbox', { name: '선반 · 상품 검색' }),
    '펜슬'
  );
  const list = screen.getByRole('region', { name: '선반 목록' });
  expect(within(list).getByText('A-01')).toBeInTheDocument();
  expect(within(list).queryByText('A 2칸')).toBeNull();
});

it('열기를 누르면 그 선반의 상품·판매 불가 재고와 최근 변동을 보이고, 목록으로 돌아온다', async () => {
  setup();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  expect(await within(shelf).findByText('10개')).toBeInTheDocument();
  expect(within(shelf).getByText('GP-050 · 판매 불가')).toBeInTheDocument();
  const changes = await within(shelf).findByRole('list', { name: '최근 변동' });
  const lines = within(changes).getAllByRole('listitem');
  expect(lines[0]).toHaveTextContent('이동');
  expect(lines[0]).toHaveTextContent('-2');
  expect(lines[1]).toHaveTextContent('재고 조정 감소 (되돌림)');
  expect(lines[1]).toHaveTextContent('-1');
  expect(lines[2]).toHaveTextContent('입고');
  expect(lines[2]).toHaveTextContent('+12');
  await user.click(within(shelf).getByRole('button', { name: '‹ 목록으로' }));
  expect(screen.getByRole('region', { name: '선반 목록' })).toBeInTheDocument();
});

it('선반 목록을 못 불러오면 숫자를 단정하지 않고 다시 확인하게 한다', async () => {
  setup(() => {
    throw new Error('boom');
  });
  expect(
    await screen.findByText(/선반 목록을 불러오지 못했어요/)
  ).toBeInTheDocument();
  expect(screen.getByLabelText('전체 선반')).toHaveTextContent('-');
});
