import { screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import type { ApiClient } from '../../core/data/httpClient';
import type { WorkRuntime } from '../../core/operations/OperationContext';
import { createTestWorkRuntime } from '../../domains/inbound/__fixtures__/workRuntime';
import { ConflictError } from '../../core/data/httpClient';
import {
  renderStation,
  stationPrefs,
} from '../outbound/__fixtures__/renderStation';
import { useScanBus } from '../../core/hardware/scan/ScanProvider';
import { AreaContext } from '../../core/operations/workArea';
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

const DESTINATIONS = {
  total: 3,
  items: [
    {
      id: 'l-1',
      code: 'A-01',
      displayName: 'A-01',
      isActive: true,
      isSystem: false,
    },
    {
      id: 'l-3',
      code: 'B-01',
      displayName: 'B-01',
      isActive: true,
      isSystem: false,
    },
    {
      id: 'l-4',
      code: 'B-02',
      displayName: 'B-02',
      isActive: true,
      isSystem: false,
    },
  ],
};

type Call = {
  path: string;
  method?: string;
  body?: unknown;
  idempotencyKey?: string;
};

function setup(
  shelves: () => unknown = () => SHELVES,
  calls: Call[] = [],
  opts: {
    move?: (o: Call) => unknown;
    capabilities?: () => Promise<{ inboundWorkflowConsistency: boolean }>;
    restoring?: boolean;
    searchFails?: boolean;
    truncated?: boolean;
  } = {}
) {
  const client: ApiClient = {
    request: (async (o: Call) => {
      calls.push(o);
      if (o.path === '/movement/move') return opts.move ? opts.move(o) : {};
      if (opts.truncated && o.path.includes('search='))
        return { total: 25, items: DESTINATIONS.items.slice(0, 1) };
      if (opts.searchFails && o.path.includes('search='))
        throw new Error('search down');
      if (o.path.startsWith('/locations/warehouses/w-1?')) return DESTINATIONS;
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
  const base = createTestWorkRuntime(client);
  const runtime = {
    ...base,
    ...(opts.capabilities ? { getCapabilities: opts.capabilities } : {}),
  } as unknown as WorkRuntime;

  const Scan = () => {
    const bus = useScanBus();

    return (
      <button
        type="button"
        onClick={() =>
          bus.emit({ code: 'A-01', source: 'hid', at: Date.now() })
        }
      >
        스캔:A-01
      </button>
    );
  };
  const Screen = opts.restoring
    ? () => (
        <AreaContext.Provider
          value={{
            operations: [],
            scope: null,
            problem: false,
            restoring: true,
            recheck: async () => {},
          }}
        >
          <LocationsScreen />
        </AreaContext.Provider>
      )
    : () => (
        <>
          <Scan />
          <LocationsScreen />
        </>
      );

  return renderStation(Screen, {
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

it('남은 이동 작업을 확인하는 동안에는 선반 상세에서 옮길 수 없다', async () => {
  const calls: Call[] = [];
  setup(undefined, calls, { restoring: true });
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  await user.click(
    await within(shelf).findByRole('button', { name: '젤 패드 재고 이동' })
  );
  const panel = screen.getByRole('region', { name: '젤 패드 옮기기' });
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  expect(
    within(panel).getByRole('button', { name: 'B-01 로 1개 옮기기' })
  ).toBeDisabled();
  expect(
    within(panel).getByText('남은 이동 작업을 먼저 확인하세요')
  ).toBeInTheDocument();
  expect(calls.some((c) => c.path === '/movement/move')).toBe(false);
});

async function openMove() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  await user.click(
    await within(shelf).findByRole('button', { name: '젤 패드 재고 이동' })
  );

  return {
    user,
    panel: screen.getByRole('region', { name: '젤 패드 옮기기' }),
  };
}

it('출발 선반을 찍으면 다른 선반을 고르라고 안내한다', async () => {
  setup();
  const { user, panel } = await openMove();
  await user.type(
    within(panel).getByLabelText('받을 선반 검색'),
    'A-01{Enter}'
  );
  expect(await within(panel).findByRole('alert')).toHaveTextContent(
    '출발 위치와 다른 로케이션을 선택하세요.'
  );
});

it('없는 선반 코드를 찍으면 등록된 선반을 고르라고 안내하고 고르면 지운다', async () => {
  setup();
  const { user, panel } = await openMove();
  const input = within(panel).getByLabelText('받을 선반 검색');
  await user.type(input, 'b-01{Enter}');
  expect(await within(panel).findByRole('alert')).toHaveTextContent(
    '등록된 도착 로케이션을 선택하세요.'
  );
  await user.clear(input);
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
});

it('같은 잘못된 코드를 다시 찍어도 안내가 다시 뜬다', async () => {
  setup();
  const { user, panel } = await openMove();
  await user.click(screen.getByRole('button', { name: '스캔:A-01' }));
  await within(panel).findByRole('alert');
  await user.click(screen.getByRole('button', { name: '스캔:A-01' }));
  expect(await within(panel).findByRole('alert')).toHaveTextContent(
    '출발 위치와 다른 로케이션을 선택하세요.'
  );
});

it('선반 검색이 실패하면 없는 선반이라고 안내하지 않는다', async () => {
  setup(undefined, [], { searchFails: true });
  const { user, panel } = await openMove();
  await user.type(
    within(panel).getByLabelText('받을 선반 검색'),
    'B-01{Enter}'
  );
  await within(panel).findByText(/선반 목록을 불러오지 못했어요/);
  expect(
    within(panel).queryByText('등록된 도착 로케이션을 선택하세요.')
  ).not.toBeInTheDocument();
});

it('고른 선반이 있어도 잘못된 코드를 찍으면 고른 선반을 비운다', async () => {
  setup();
  const { user, panel } = await openMove();
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  await user.type(
    within(panel).getByLabelText('받을 선반 검색'),
    'Z-99{Enter}'
  );
  await within(panel).findByRole('alert');
  expect(
    within(panel).getByRole('button', { name: '받을 선반을 고르세요' })
  ).toBeDisabled();
});

it('검색 결과가 잘려 맞는 선반을 못 받았으면 없는 선반이라고 하지 않는다', async () => {
  setup(undefined, [], { truncated: true });
  const { user, panel } = await openMove();
  await user.type(
    within(panel).getByLabelText('받을 선반 검색'),
    'Z-99{Enter}'
  );
  await new Promise((r) => setTimeout(r, 50));
  expect(within(panel).queryByRole('alert')).not.toBeInTheDocument();
});

it('선반 상세에서 상품을 받을 선반으로 옮긴다', async () => {
  const calls: Call[] = [];
  setup(undefined, calls);
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  await user.click(
    await within(shelf).findByRole('button', { name: '젤 패드 재고 이동' })
  );

  const panel = screen.getByRole('region', { name: '젤 패드 옮기기' });
  expect(
    within(panel).getByRole('button', { name: '받을 선반을 고르세요' })
  ).toBeDisabled();
  expect(
    within(panel).queryByRole('button', { name: 'A-01 고르기' })
  ).not.toBeInTheDocument();
  await user.click(within(panel).getByRole('button', { name: '수량 늘리기' }));
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  await user.click(
    within(panel).getByRole('button', { name: 'B-01 로 2개 옮기기' })
  );

  await screen.findByText('젤 패드 2개를 B-01 로 옮겼어요');
  const move = calls.find((c) => c.path === '/movement/move');
  expect(move?.body).toMatchObject({
    warehouseId: 'w-1',
    lines: [
      {
        skuId: 's-1',
        fromLocationId: 'l-1',
        toLocationId: 'l-3',
        quantity: 2,
        memo: '재배치',
      },
    ],
  });
  expect(
    screen.queryByRole('region', { name: '젤 패드 옮기기' })
  ).not.toBeInTheDocument();
});

it('판매 불가 재고 줄에는 재고 이동 버튼이 없다', async () => {
  setup();
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  expect(
    await within(shelf).findAllByRole('button', { name: '젤 패드 재고 이동' })
  ).toHaveLength(1);
});

async function openMovePanel() {
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: 'A-01 열기' }));
  const shelf = screen.getByRole('region', { name: 'A-01 선반' });
  await user.click(
    await within(shelf).findByRole('button', { name: '젤 패드 재고 이동' })
  );

  return {
    user,
    panel: screen.getByRole('region', { name: '젤 패드 옮기기' }),
  };
}

it('거절된 이동 뒤 받을 선반을 바꾸면 새 요청으로 다시 보낸다', async () => {
  const calls: Call[] = [];
  let first = true;
  setup(undefined, calls, {
    move: () => {
      if (first) {
        first = false;
        throw new ConflictError(
          'inactive destination',
          'MOVEMENT_DESTINATION_INACTIVE'
        );
      }

      return {};
    },
  });
  const { user, panel } = await openMovePanel();
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  await user.click(
    within(panel).getByRole('button', { name: 'B-01 로 1개 옮기기' })
  );
  await within(panel).findByRole('alert');
  await user.click(within(panel).getByRole('button', { name: 'B-02 고르기' }));
  await user.click(
    within(panel).getByRole('button', { name: 'B-02 로 1개 옮기기' })
  );

  await screen.findByText('젤 패드 1개를 B-02 로 옮겼어요');
  const moves = calls.filter((c) => c.path === '/movement/move');
  expect(moves).toHaveLength(2);
  expect(moves[0].idempotencyKey).not.toBe(moves[1].idempotencyKey);
});

it('확인을 기다리는 동안 취소하면 이동을 보내지 않는다', async () => {
  const calls: Call[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => (release = resolve));
  setup(undefined, calls, {
    capabilities: async () => {
      await gate;
      return { inboundWorkflowConsistency: true };
    },
  });
  const { user, panel } = await openMovePanel();
  await user.click(
    await within(panel).findByRole('button', { name: 'B-01 고르기' })
  );
  await user.click(
    within(panel).getByRole('button', { name: 'B-01 로 1개 옮기기' })
  );
  await user.click(within(panel).getByRole('button', { name: '취소' }));
  release();
  await new Promise((resolve) => setTimeout(resolve, 20));

  expect(calls.filter((c) => c.path === '/movement/move')).toHaveLength(0);
});
