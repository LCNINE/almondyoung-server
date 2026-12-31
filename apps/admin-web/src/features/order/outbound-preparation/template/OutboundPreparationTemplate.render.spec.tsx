/** @jest-environment jsdom */
import * as React from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { permissionLabel } from '@/lib/auth/permission-labels';
import { useOutboundPreparationSummary } from '@/lib/services/orders';
import type {
  OutboundPreparationSummary,
  PreparationBucket,
  PreparationShipmentDto,
} from '@/lib/types/dto/fulfillment';
import type {
  PreparationInput,
  PreparationProgress,
} from '@/lib/services/orders/outbound-preparation-runner';
import OutboundPreparationTemplate from './OutboundPreparationTemplate';
import { subDays } from 'date-fns';
import { toLocalDateString } from '@/lib/utils/date';
import { defaultSearchForm, toPreparationSearch } from '../preparation-search';

const DEFAULT_SEARCH = {
  ...toPreparationSearch(defaultSearchForm()),
  kind: 'general',
};

const mockRun = jest.fn<
  Promise<PreparationProgress>,
  [
    PreparationInput & {
      onProgress: (p: PreparationProgress) => void;
      assertActive: () => void;
    },
  ]
>();
const mockSplit = jest.fn();
const mockRefetch = jest.fn();
let mockKeyCounter = 0;
let mockAllowed = true;
let mockShipmentReadAllowed = true;
type MockBatch = {
  batchNumber: string;
  name: string;
  status: string;
  startedAt?: string;
  workItems: { shipmentId: string; status: string }[];
};
const mockLoadBatch = jest.fn<Promise<MockBatch>, [string]>();
let mockConsolidationAllowed = true;
let mockSummary: OutboundPreparationSummary;
let mockError = false;
let mockParams = new URLSearchParams();
const mockReplace = jest.fn();

jest.mock('next/navigation', () => ({
  useRouter: () => ({ replace: mockReplace }),
  usePathname: () => '/order/waybill-issue',
  useSearchParams: () => mockParams,
}));

jest.mock('@/lib/services/orders', () => ({
  useWaybillSenderPreview: (ids: string[]) => ({
    isPending: false,
    isError: false,
    data: ids.map((shipmentId) => ({
      shipmentId,
      name: '위탁업체',
      source: 'profile',
      beforePlan: true,
    })),
  }),
  useLoadMoreOutboundPreparation: Object.assign(
    () => ({ mutate: jest.fn(), isPending: false, isError: false }),
    { permission: ['fulfillment.shipment.read'] }
  ),
  useOutboundPreparationSummary: jest.fn(() => ({
    data: mockSummary,
    isError: mockError,
    isLoading: false,
    refetch: mockRefetch,
  })),
  useRunOutboundPreparation: Object.assign(
    () => ({ mutateAsync: mockRun, isPending: false }),
    { permission: ['fulfillment.warehouse.operate'] }
  ),
  useSplitUnreservedMany: Object.assign(
    () => ({ mutateAsync: mockSplit, isPending: false }),
    { permission: ['fulfillment.warehouse.operate'] }
  ),
  useCreateShipmentConsolidation: Object.assign(jest.fn(), {
    permission: ['fulfillment.shipment.consolidate'],
  }),
  createIdempotentCommand: (data: unknown) => ({
    data,
    idempotencyKey: `split-${++mockKeyCounter}`,
  }),
  useLoadOutboundBatchV2: () => mockLoadBatch,
  getServerDenyMessage: (_error: unknown, fallback: string) => fallback,
  parseServerError: jest.requireActual('@/lib/api/server-error')
    .parseServerError,
}));

const mockWarehouses = [
  {
    id: 'w1',
    name: '부천 물류창고',
    supportedPickingStrategies: ['pick_to_tote', 'aggregate_then_sort'],
  },
];
let mockWarehousesLoaded = true;

jest.mock('@/lib/services/inventory/queries', () => ({
  useWarehouses: () =>
    mockWarehousesLoaded
      ? { data: mockWarehouses, isSuccess: true }
      : { data: undefined, isSuccess: false },
}));

jest.mock('@/hooks/use-permission', () => ({
  useCan: () => ({ status: 'ready', allowed: mockShipmentReadAllowed }),
  useCanRun: (action: { permission: readonly string[] }) => ({
    status: 'ready',
    allowed:
      mockAllowed &&
      (!action.permission.includes('fulfillment.shipment.consolidate') ||
        mockConsolidationAllowed),
  }),
  usePermissionCheck: () => ({ canRun: () => mockAllowed }),
  useCanOpen: () => ({ status: 'ready', allowed: true }),
}));

jest.mock(
  '@/features/order/one-order-direct/direct-delivery-awaiting-line',
  () => ({
    DirectDeliveryAwaitingLine: () => null,
  })
);
jest.mock('@/features/order/fulfillments/detail/consolidation-sheet', () => ({
  ConsolidationSheet: ({
    shipmentId,
    onPrepare,
  }: {
    shipmentId: string;
    onPrepare?: (id: string) => void;
  }) => (
    <div role="dialog" aria-label="묶음">
      {shipmentId}
      <button onClick={() => onPrepare?.('ready-2')}>이 상자 송장 발급</button>
    </div>
  ),
}));

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));

class NoopResizeObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

globalThis.ResizeObserver = NoopResizeObserver;
Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

function shipments(
  bucket: PreparationBucket,
  count: number
): PreparationShipmentDto[] {
  return Array.from({ length: count }, (_, index) => ({
    shipmentId: `${bucket}-${index + 1}`,
    orderNos: [`AY-${bucket}-${index + 1}`],
    itemSummary: '상품',
    allocationTier: 'normal' as const,
    fulfillmentOrderIds: [],
    totalQty: 1,
    single: index < 7,
    reason: bucket === 'needs_info' ? '배송 정보가 부족해요' : null,
    ...(bucket === 'partial' && {
      lines: [{ name: '상품', qty: 3, reservedQty: 2 }],
    }),
  }));
}

function result(
  changes: Partial<PreparationProgress> = {}
): PreparationProgress {
  return {
    stage: 'join',
    retrying: false,
    planned: 35,
    waybilled: 35,
    joined: 35,
    total: 35,
    batchId: 'batch-1',
    batchName: '11/05 토탈피킹 #1',
    failures: [],
    ...changes,
  };
}

// 판매처·화주 칸의 «전체»와 겹치지 않게 머리 칸으로 찾는다
function totalRow() {
  const element = screen.getByRole('rowheader', { name: '전체' }).closest('tr');

  if (!element) {
    throw new Error('Missing row: 전체');
  }

  return within(element);
}

function row(label: string) {
  const element = screen.getByText(label).closest('tr');

  if (!element) {
    throw new Error(`Missing row: ${label}`);
  }

  return within(element);
}

function checkedRows() {
  return document.querySelectorAll(
    'tbody [role="checkbox"][aria-checked="true"]'
  );
}

function batchData(
  data: Partial<MockBatch> = {},
  inBatch = Array.from({ length: 35 }, (_, index) => `ready-${index + 1}`)
): MockBatch {
  return {
    batchNumber: 'OB-1A2B3C4D5E6F',
    name: '11/05 토탈피킹 #1',
    status: 'created',
    workItems: inBatch.map((shipmentId) => ({ shipmentId, status: 'queued' })),
    ...data,
  };
}

const steps = (section: HTMLElement) =>
  within(section)
    .queryAllByRole('listitem')
    .map((item) => item.textContent);

async function start() {
  await userEvent.click(
    row('완전출고').getByRole('button', { name: '송장 발급' })
  );
  await userEvent.click(screen.getByRole('button', { name: '시작' }));
}

beforeEach(() => {
  jest.clearAllMocks();
  mockRun.mockReset();
  mockKeyCounter = 0;
  mockAllowed = true;
  mockShipmentReadAllowed = true;
  mockLoadBatch.mockReset();
  mockLoadBatch.mockImplementation(async () => {
    const joined = new Set<string>();

    for (const [index, [call]] of mockRun.mock.calls.entries()) {
      const done = await mockRun.mock.results[index]?.value.catch(() => null);
      const failed = new Set(
        (done?.failures ?? []).map(
          (failure: { shipmentId: string }) => failure.shipmentId
        )
      );

      for (const id of call.shipmentIds) {
        if (done && !failed.has(id)) {
          joined.add(id);
        }
      }
    }

    return batchData({}, [...joined]);
  });
  mockConsolidationAllowed = true;
  mockError = false;
  mockParams = new URLSearchParams();
  mockWarehousesLoaded = true;
  mockSummary = {
    warehouseId: 'w1',
    awaitingMatchingCount: 12,
    buckets: (
      [
        ['ready', 35],
        ['partial', 33],
        ['unavailable', 0],
        ['mergeable', 4],
        ['resume', 3],
        ['needs_info', 2],
      ] as const
    ).map(([bucket, count]) => ({
      bucket,
      count,
      singleCount: bucket === 'ready' ? 7 : 0,
      multiCount: bucket === 'ready' ? 28 : 0,
      shipments: shipments(bucket, count),
    })),
  };
  mockRun.mockImplementation(async ({ onProgress }) => {
    const progress = result();
    onProgress(progress);

    return progress;
  });
  mockSplit.mockResolvedValue({ succeeded: ['partial-1'], failed: [] });
});

describe('OutboundPreparationTemplate', () => {
  it('고른 조건은 검색을 눌러야 내역에 건다', async () => {
    mockSummary.holders = [
      { key: 'own', name: '자사', count: 30 },
      { key: 'h1', name: '업체가', count: 2 },
    ];

    render(<OutboundPreparationTemplate />);

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      DEFAULT_SEARCH
    );

    await userEvent.click(screen.getByRole('radio', { name: '일주일' }));
    await userEvent.click(screen.getByRole('combobox', { name: '판매처' }));
    await userEvent.click(screen.getByRole('option', { name: '쿠팡' }));
    await userEvent.click(screen.getByRole('combobox', { name: '화주' }));
    await userEvent.click(screen.getByRole('option', { name: '업체가 2' }));

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      DEFAULT_SEARCH
    );

    await userEvent.click(screen.getByRole('button', { name: '검색' }));

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      {
        orderedFrom: toLocalDateString(subDays(new Date(), 6)),
        orderedTo: toLocalDateString(new Date()),
        channels: ['coupang'],
        holders: ['h1'],
        kind: 'general',
      }
    );
  });

  it('받는 분이나 주문번호로 찾으면 아무것도 고르지 않은 채 열고, 고른 한 건만 발급한다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.type(
      screen.getByRole('textbox', { name: '받는 분·주문번호' }),
      '가나{Enter}'
    );

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      { ...DEFAULT_SEARCH, keyword: '가나' }
    );
    expect(
      row('완전출고').getByRole<HTMLButtonElement>('button', {
        name: '송장 발급',
      }).disabled
    ).toBe(true);

    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );
    expect(checkedRows()).toHaveLength(0);

    await userEvent.click(screen.getByLabelText('#AY-ready-3 선택'));
    await start();

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual(['ready-3']);
  });

  it('검색어로 찾은 줄의 주문내역 링크는 찾은 상자만 싣고 검색어는 싣지 않는다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.type(
      screen.getByRole('textbox', { name: '받는 분·주문번호' }),
      '가나{Enter}'
    );
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    const href =
      screen
        .getByRole('link', { name: /주문내역에서 보기/ })
        .getAttribute('href') ?? '';

    expect(
      new URLSearchParams(href.split('?')[1]).get('boxShipments')?.split(',')
    ).toHaveLength(35);
    expect(decodeURIComponent(href)).not.toContain('가나');
  });

  it('찾은 장수를 알리고, 이름으로 찾을 권한이 없으면 주문번호로만 찾았다고 알린다', async () => {
    mockSummary.keywordScope = 'order_no';
    render(<OutboundPreparationTemplate />);
    await userEvent.type(
      screen.getByRole('textbox', { name: '받는 분·주문번호' }),
      '가나{Enter}'
    );

    const found = screen.getByRole('status', { name: '검색 결과' });

    expect(found.textContent).toContain('77장');
    expect(found.textContent).toContain('주문번호로만');
    expect(found.textContent).toContain(
      permissionLabel('fulfillment.recipient.read')
    );
  });

  it('찾은 상자가 없으면 이 창고의 송장 대기 상자 중에 없다고 알린다', async () => {
    mockSummary.keywordScope = 'full';
    mockSummary.buckets = mockSummary.buckets.map((entry) => ({
      ...entry,
      count: 0,
      shipments: [],
    }));
    render(<OutboundPreparationTemplate />);
    await userEvent.type(
      screen.getByRole('textbox', { name: '받는 분·주문번호' }),
      '가나{Enter}'
    );

    expect(
      screen.getByRole('status', { name: '검색 결과' }).textContent
    ).toContain('없어요');
  });

  it('화주가 하나뿐이면 화주 조건을 두지 않는다', () => {
    mockSummary.holders = [{ key: 'own', name: '자사', count: 30 }];

    render(<OutboundPreparationTemplate />);

    expect(screen.queryByRole('combobox', { name: '화주' })).toBeNull();
  });

  it('시작일이 종료일보다 늦으면 알리고 검색을 막는다', () => {
    render(<OutboundPreparationTemplate />);

    fireEvent.change(screen.getByLabelText('주문일자 시작'), {
      target: { value: '2999-01-01' },
    });

    expect(screen.getByRole('alert').textContent).toBe(
      '시작일이 종료일보다 늦습니다.'
    );
    expect(
      screen.getByRole('button', { name: '검색' }).hasAttribute('disabled')
    ).toBe(true);
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: '임의기간' }).checked
    ).toBe(true);
  });

  it('전체 내역은 세 분류의 상자를 구분과 함께 보여 주고, 고르거나 발급하지 않는다', async () => {
    render(<OutboundPreparationTemplate />);

    await userEvent.click(totalRow().getByRole('button', { name: '내역보기' }));

    const list = within(screen.getByRole('region', { name: '전체 내역' }));

    expect(list.getAllByRole('row')).toHaveLength(1 + 35 + 33);
    expect(list.getAllByText('완전출고')).toHaveLength(35);
    expect(list.getAllByText('부분출고')).toHaveLength(33);
    expect(list.queryByRole('checkbox')).toBeNull();
    expect(list.queryByRole('button')).toBeNull();
  });

  it('별도인쇄건 탭은 장수를 달고, 누르면 그 상자만 읽어 송장 출력 대상 줄만 보인다', async () => {
    mockSummary.kindCounts = { general: 68, apart: 3 };

    render(<OutboundPreparationTemplate />);

    const apartTab = screen.getByRole('tab', { name: '별도인쇄건 3' });

    expect(apartTab.getAttribute('aria-selected')).toBe('false');
    expect(screen.getByText('합칠 주문 있음')).toBeTruthy();

    await userEvent.click(apartTab);

    expect(apartTab.getAttribute('aria-selected')).toBe('true');
    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      { ...DEFAULT_SEARCH, kind: 'apart' }
    );
    expect(screen.queryByText('합칠 주문 있음')).toBeNull();
    expect(screen.queryByText('미할당(미매칭)')).toBeNull();
    expect(
      row('완전출고').getByRole('button', { name: '송장 발급' })
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '차수별 송장내역' }).getAttribute('href')
    ).toBe('/order/outbound-batches');
  });

  it('별도인쇄건 상자는 목록에서 사유를 보인다', async () => {
    mockSummary.buckets[0].shipments[0].apartReasons = ['missing', 'exchange'];

    render(<OutboundPreparationTemplate />);

    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    expect(screen.getByText('누락 재발송 · 교환')).toBeTruthy();
  });

  it('시작일보다 오래돼 빠진 상자를 알리고, 보기를 누르면 시작일을 풀어 검색한다', async () => {
    mockSummary.beforeRangeCount = 2;

    render(<OutboundPreparationTemplate />);

    const notice = screen.getByText(/3개월보다 오래된 인쇄대기 상자가/);

    expect(notice.textContent).toContain('2장 있어요.');

    await userEvent.click(within(notice).getByRole('button', { name: '보기' }));

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      { orderedTo: DEFAULT_SEARCH.orderedTo, kind: 'general' }
    );
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: '임의기간' }).checked
    ).toBe(true);
  });

  it('판매처별 자세히 보기는 판매처마다 세 분류 장수와 합계를 펼친다', async () => {
    mockSummary.channelCounts = [
      { channel: 'medusa', ready: 5, partial: 2, unavailable: 1 },
      { channel: 'coupang', ready: 1, partial: 0, unavailable: 0 },
    ];

    render(<OutboundPreparationTemplate />);

    const toggle = screen.getByRole('button', { name: '판매처별 자세히 보기' });

    expect(toggle.getAttribute('aria-expanded')).toBe('false');

    await userEvent.click(toggle);

    const table = within(
      screen.getByRole('table', { name: '판매처별 인쇄대기 송장 수' })
    );

    expect(
      table
        .getAllByRole('row')
        .slice(1)
        .map((element) => element.textContent)
    ).toEqual(['자사몰5장2장1장8장', '쿠팡1장0장0장1장']);
  });

  it('일자별 현황의 장수를 누르면 그 하루 주문으로 검색한다', async () => {
    mockSummary.dateCounts = [
      { date: '2026-12-03', count: 1 },
      { date: '2026-12-04', count: 2 },
      { date: '2026-12-08', count: 6 },
    ];

    render(<OutboundPreparationTemplate />);

    const section = within(
      screen.getByRole('region', { name: '일자별 인쇄대기 송장 현황' })
    );

    expect(section.getAllByRole('row')).toHaveLength(3);

    await userEvent.click(
      section.getByRole('button', { name: '2026-12-04 주문 2장만 보기' })
    );

    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      { orderedFrom: '2026-12-04', orderedTo: '2026-12-04', kind: 'general' }
    );
  });

  it('모든 줄의 내역에서 그 줄의 상자에 든 주문만 주문내역 새 탭으로 연다', async () => {
    // 장수는 불러온 상자 수가 아니라 분류의 전체 장수다
    mockSummary = {
      ...mockSummary,
      buckets: mockSummary.buckets.map((bucket) =>
        bucket.bucket === 'ready'
          ? { ...bucket, count: 240 }
          : bucket.bucket === 'unavailable'
            ? { ...bucket, count: 6 }
            : bucket
      ),
    };
    render(<OutboundPreparationTemplate />);

    const historyOf = (region: string) => {
      const link = within(
        screen.getByRole('region', { name: region })
      ).getByRole('link', { name: /주문내역에서 보기/ });
      const href = link.getAttribute('href') ?? '';

      expect(link.getAttribute('target')).toBe('_blank');
      expect(href.startsWith('/order/history?')).toBe(true);

      return Object.fromEntries(new URLSearchParams(href.split('?')[1]));
    };
    const search = {
      boxWarehouse: 'w1',
      boxFrom: DEFAULT_SEARCH.orderedFrom,
      boxTo: DEFAULT_SEARCH.orderedTo,
    };

    for (const [label, rowKey, count] of [
      ['완전출고', 'ready', '240'],
      ['합칠 주문 있음', 'mergeable', '4'],
    ] as const) {
      await userEvent.click(
        row(label).getByRole('button', { name: '내역보기' })
      );

      expect(historyOf(`${label} 내역`)).toMatchObject({
        ...search,
        boxRow: rowKey,
        boxKind: 'general',
        boxCount: count,
      });
    }

    await userEvent.click(totalRow().getByRole('button', { name: '내역보기' }));

    expect(historyOf('전체 내역')).toMatchObject({
      ...search,
      boxRow: 'all',
      boxCount: String(240 + 33 + 6),
    });

    await userEvent.click(screen.getByRole('tab', { name: '별도인쇄건' }));
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    expect(historyOf('완전출고 내역')).toMatchObject({
      ...search,
      boxRow: 'ready',
      boxKind: 'apart',
    });
  });

  it('고른 상자가 줄의 일부일 때만 주문내역 링크가 그 상자들만 싣는다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    const history = () =>
      new URLSearchParams(
        (
          within(screen.getByRole('region', { name: '완전출고 내역' }))
            .getByRole('link', { name: /주문내역에서 보기/ })
            .getAttribute('href') ?? ''
        ).split('?')[1]
      );
    const all = screen.getByLabelText('전체 선택');

    expect(history().get('boxShipments')).toBeNull();
    expect(history().get('boxCount')).toBe('35');

    await userEvent.click(all);
    expect(history().get('boxShipments')).toBeNull();

    await userEvent.click(screen.getByLabelText('#AY-ready-2 선택'));
    await userEvent.click(screen.getByLabelText('#AY-ready-5 선택'));
    expect(history().get('boxShipments')).toBe('ready-2,ready-5');
    expect(history().get('boxCount')).toBe('2');

    await userEvent.click(all);
    expect(history().get('boxShipments')).toBeNull();
    expect(history().get('boxCount')).toBe('35');
  });

  it('상자 조회 권한이 없으면 안내를 보여 주고 summary 조회를 끈다', () => {
    mockShipmentReadAllowed = false;

    render(<OutboundPreparationTemplate />);

    expect(
      screen.getByText(
        `상자 목록은 ${permissionLabel('fulfillment.shipment.read')} 권한이 있어야 볼 수 있습니다.`
      )
    ).toBeTruthy();
    expect(useOutboundPreparationSummary).toHaveBeenCalledWith(
      'w1',
      false,
      'always',
      DEFAULT_SEARCH
    );
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 불러오기' })).toBeNull();
  });

  it('분류 순서와 35장, 단일 7 / 합포 28을 보여 주고 출고불가 내역은 끈다', () => {
    render(<OutboundPreparationTemplate />);

    expect(row('완전출고').getByText('35장')).toBeTruthy();
    expect(row('완전출고').getByText('단일 : 7장 / 합포 : 28장')).toBeTruthy();
    // 전체 줄은 송장 출력 대상 세 분류를 더한다
    expect(totalRow().getByText('68장')).toBeTruthy();
    expect(totalRow().queryByRole('button', { name: '송장 발급' })).toBeNull();
    expect(
      screen
        .getAllByRole('row')
        .slice(1)
        .map((element) => element.querySelector('th, td')?.textContent)
    ).toEqual([
      '● 전체',
      '전체',
      '● 출고가능여부별',
      '완전출고',
      '부분출고',
      '출고불가',
      '미할당(미매칭)',
      '● 확인이 필요한 상자',
      '합칠 주문 있음',
      '이어서 처리',
      '정보 부족',
      '배정 제외·발송 보류',
    ]);
    expect(
      row('출고불가')
        .getByRole('button', { name: '내역보기' })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(
      row('미할당(미매칭)')
        .getByRole('link', { name: '매칭하러 가기' })
        .getAttribute('href')
    ).toBe('/order/matching');
  });

  it('확인 문구를 보여 주고 35개 상자를 기본 토탈피킹으로 시작한다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '송장 발급' })
    );

    expect(screen.getByText('완전출고 35건의 송장을 발급할까요?')).toBeTruthy();
    expect(
      screen.getByText(
        '상자 확정, 송장 발급, 출고 배치에 담기까지 한 번에 처리합니다.'
      )
    ).toBeTruthy();
    const sender = screen.getByRole('region', { name: '송장 보내는 분' });
    expect(sender.textContent).toContain('위탁업체35상자');
    expect(sender.textContent).toContain('상자 확정 때 다시 정해져요');
    await userEvent.click(screen.getByRole('button', { name: '시작' }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledTimes(1));

    expect(mockRun.mock.calls[0][0]).toMatchObject({
      warehouseId: 'w1',
      pickingMethod: 'total_picking',
    });
    expect(mockRun.mock.calls[0][0].shipmentIds).toHaveLength(35);
    expect(screen.getByText(/상자 확정 35\/35/)).toBeTruthy();
    expect(screen.getByText(/송장 발급 35\/35/)).toBeTruthy();
    expect(screen.getByText(/출고 배치에 담기 35\/35/)).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '출고 진행 열기' }).getAttribute('href')
    ).toBe('/order/outbound-batches?batchId=batch-1');
  });

  it('실패한 상자 하나만 같은 배치로 재시도하고 누적 결과와 주문번호를 유지한다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 34,
        joined: 34,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'waybill',
            message: '한진 주소 확인 불가',
            retryable: true,
          },
        ],
      })
    );
    mockRun.mockResolvedValueOnce(
      result({ planned: 1, waybilled: 1, joined: 1, total: 1, batchName: null })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText('AY-ready-1', { exact: false })
    ).toBeTruthy();
    expect(screen.getByText('한진 주소 확인 불가')).toBeTruthy();
    // 다시 시도로 안 풀리는 멈춘 송장은 상자 상세에서 끊는다(#1241).
    expect(
      screen.getByRole('link', { name: '상자 보기' }).getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=ready-1');
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await waitFor(() => expect(mockRun).toHaveBeenCalledTimes(2));

    expect(mockRun.mock.calls[1][0]).toMatchObject({
      shipmentIds: ['ready-1'],
      existingBatchId: 'batch-1',
    });
    expect(screen.getByText(/상자 확정 35\/35/)).toBeTruthy();
    expect(screen.getByText(/송장 발급 35\/35/)).toBeTruthy();
    expect(screen.getByText(/출고 배치에 담기 35\/35/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('확정 오류는 상자 보기와 다시 시도를 함께 남긴다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 34,
        joined: 34,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'waybill',
            message: '송장 발급 결과를 확인해야 해요',
            retryable: false,
          },
        ],
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText('송장 발급 결과를 확인해야 해요')
    ).toBeTruthy();
    expect(
      screen.getByRole('link', { name: '상자 보기' }).getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=ready-1');
    expect(screen.getByRole('button', { name: '다시 시도' })).toBeTruthy();
  });

  it('셀메이트가 내보내는 상자는 다시 시도를 두지 않는다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 35,
        joined: 34,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'join',
            message:
              '셀메이트가 내보내는 주문이에요. 이 상자는 두고 넘어가 주세요',
            retryable: false,
            code: 'SHIPMENT_HANDED_OVER_TO_SELLMATE',
          },
        ],
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText(
        '셀메이트가 내보내는 주문이에요. 이 상자는 두고 넘어가 주세요'
      )
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  });

  it('배치를 만들었어도 담긴 상자가 없으면 실패로 보이고 배치 열기를 숨긴다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        joined: 0,
        failures: Array.from({ length: 35 }, (_, index) => ({
          shipmentId: `ready-${index + 1}`,
          stage: 'join' as const,
          message:
            '셀메이트가 내보내는 주문이에요. 이 상자는 두고 넘어가 주세요',
          retryable: false,
          code: 'SHIPMENT_HANDED_OVER_TO_SELLMATE',
        })),
      })
    );
    mockLoadBatch.mockResolvedValue(batchData({}, []));
    render(<OutboundPreparationTemplate />);
    await start();

    expect(await screen.findByText('35상자 준비 실패')).toBeTruthy();
    expect(screen.queryByRole('link', { name: '출고 진행 열기' })).toBeNull();
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
    expect(screen.getByRole('button', { name: '닫기' })).toBeTruthy();
  });

  it('권한이 없으면 쓰기 버튼을 보여 주지 않는다', () => {
    mockAllowed = false;
    render(<OutboundPreparationTemplate />);

    expect(screen.queryByRole('button', { name: '송장 발급' })).toBeNull();
    expect(
      screen.queryByRole('button', { name: '이어서 송장 발급' })
    ).toBeNull();
    expect(
      screen.queryByRole('button', { name: '있는 것만 먼저 보내기' })
    ).toBeNull();
  });

  it('100건만 미리 체크하고 해제한 상자는 준비에서 제외한다', async () => {
    mockSummary.buckets[0] = {
      ...mockSummary.buckets[0],
      count: 101,
      shipments: shipments('ready', 101),
    };
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    expect(screen.getByText('한 번에 100건까지 처리해요')).toBeTruthy();
    const all = screen.getByLabelText('앞 100건 선택');
    const first = screen.getByLabelText('#AY-ready-1 선택');
    const last = screen.getByLabelText('#AY-ready-101 선택');
    expect(checkedRows()).toHaveLength(100);
    expect(all.getAttribute('aria-checked')).toBe('true');
    await userEvent.click(last);
    expect(last.getAttribute('aria-checked')).toBe('false');
    await userEvent.click(first);
    expect(all.getAttribute('aria-checked')).toBe('mixed');

    await userEvent.click(all);
    expect(checkedRows()).toHaveLength(100);
    expect(first.getAttribute('aria-checked')).toBe('true');
    expect(last.getAttribute('aria-checked')).toBe('false');

    await userEvent.click(first);
    await userEvent.click(last);
    expect(checkedRows()).toHaveLength(100);
    expect(all.getAttribute('aria-checked')).toBe('mixed');
    await userEvent.click(all);
    expect(first.getAttribute('aria-checked')).toBe('true');
    expect(last.getAttribute('aria-checked')).toBe('false');

    await userEvent.click(first);
    await start();

    expect(mockRun.mock.calls[0][0].shipmentIds).toHaveLength(99);
    expect(mockRun.mock.calls[0][0].shipmentIds).not.toContain('ready-1');
  });

  it('전체 해제한 뒤 고른 상자만 준비하고 건수를 그대로 보여 준다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );
    const all = screen.getByLabelText('전체 선택');
    expect(all.getAttribute('aria-checked')).toBe('true');

    await userEvent.click(all);
    expect(checkedRows()).toHaveLength(0);
    expect(all.getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText('완전출고 내역 · 0건 선택')).toBeTruthy();
    expect(
      row('완전출고')
        .getByRole('button', { name: '송장 발급' })
        .hasAttribute('disabled')
    ).toBe(true);

    await userEvent.click(screen.getByLabelText('#AY-ready-2 선택'));
    expect(all.getAttribute('aria-checked')).toBe('mixed');
    expect(screen.getByText('완전출고 내역 · 1건 선택')).toBeTruthy();
    expect(row('완전출고').getByText('1건 선택')).toBeTruthy();
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '송장 발급' })
    );
    expect(screen.getByText('완전출고 1건의 송장을 발급할까요?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual(['ready-2']);
  });

  it('결품으로 돌아온 상자는 맨 위에 따로 보이고 미리 체크·전체 선택에서 빠지며, 고르면 함께 준비한다', async () => {
    const [returned, ...rest] = shipments('ready', 3);
    mockSummary.buckets[0] = {
      ...mockSummary.buckets[0],
      count: 3,
      shortPickCount: 1,
      shipments: [
        {
          ...returned,
          shortPick: [{ name: '상품', locationCode: 'A-01-01', shortQty: 1 }],
        },
        ...rest,
      ],
    };
    render(<OutboundPreparationTemplate />);

    expect(row('완전출고').getByText('2건 선택')).toBeTruthy();
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );

    const rows = within(screen.getByRole('region', { name: '완전출고 내역' }))
      .getAllByRole('row')
      .slice(1)
      .map((element) => element.textContent);
    expect(rows[0]).toContain(
      '결품으로 돌아온 상자 1건 — 자리 수량을 확인한 뒤 하나씩 골라 주세요'
    );
    expect(rows[1]).toContain('결품 — 상품 1개 모자람 (A-01-01)');
    expect(rows[2]).toBe('그 밖의 상자');
    const picked = screen.getByLabelText('#AY-ready-1 선택');
    const all = screen.getByLabelText('결품 상자 빼고 전체 선택');
    expect(picked.getAttribute('aria-checked')).toBe('false');
    expect(all.getAttribute('aria-checked')).toBe('true');

    await userEvent.click(all);
    await userEvent.click(all);
    expect(picked.getAttribute('aria-checked')).toBe('false');
    expect(checkedRows()).toHaveLength(2);

    await userEvent.click(picked);
    await userEvent.click(all);
    expect(picked.getAttribute('aria-checked')).toBe('true');
    expect(checkedRows()).toHaveLength(1);
    await userEvent.click(all);
    expect(picked.getAttribute('aria-checked')).toBe('true');
    expect(checkedRows()).toHaveLength(3);
    await start();

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual([
      'ready-1',
      'ready-2',
      'ready-3',
    ]);
  });

  it('결품 상자 하나를 고른 채 101건에서 전체 선택하면 99건을 더해 체크로 보이고, 다시 누르면 결품 상자만 남긴다', async () => {
    const [returned, ...rest] = shipments('ready', 102);
    mockSummary.buckets[0] = {
      ...mockSummary.buckets[0],
      count: 102,
      shortPickCount: 1,
      shipments: [
        {
          ...returned,
          shortPick: [{ name: '상품', locationCode: 'A-01-01', shortQty: 1 }],
        },
        ...rest,
      ],
    };
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '내역보기' })
    );
    const all = screen.getByLabelText('결품 상자 빼고 앞 100건 선택');

    await userEvent.click(all);
    await userEvent.click(screen.getByLabelText('#AY-ready-1 선택'));
    expect(all.getAttribute('aria-label')).toBe('결품 상자 빼고 앞 99건 선택');
    await userEvent.click(all);
    expect(checkedRows()).toHaveLength(100);
    expect(all.getAttribute('aria-checked')).toBe('true');

    await userEvent.click(all);
    expect(checkedRows()).toHaveLength(1);
  });

  it('부분출고에서 체크한 상자만 나누고 성공·실패 건수를 결과 창에 보여 준다', async () => {
    mockSplit.mockResolvedValueOnce({
      succeeded: ['partial-2'],
      failed: [{ shipmentId: 'partial-3', message: '실패' }],
    });
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('부분출고').getByRole('button', { name: '내역보기' })
    );
    await userEvent.click(screen.getByLabelText('#AY-partial-1 선택'));
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));

    await waitFor(() => expect(mockSplit).toHaveBeenCalledTimes(1));
    expect(mockSplit.mock.calls[0][0].data.shipmentIds).toHaveLength(32);
    expect(mockSplit.mock.calls[0][0].data.shipmentIds).not.toContain(
      'partial-1'
    );

    const dialog = await screen.findByRole('dialog', {
      name: '1건을 나눴습니다',
    });

    expect(within(dialog).getByText('1건은 나누지 못했습니다')).toBeTruthy();
    expect(within(dialog).getByText('#AY-partial-2')).toBeTruthy();
    expect(within(dialog).getByText('지금 보낼 2 · 기다릴 1')).toBeTruthy();
  });

  it('부분출고 내역과 나누기 확인 창에 품목별 주문·지금 보낼·기다릴 수량을 보여 준다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('부분출고').getByRole('button', { name: '내역보기' })
    );

    expect(row('#AY-partial-1').getByText('1개 부족')).toBeTruthy();

    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );

    const dialog = screen.getByRole('alertdialog');

    expect(
      within(dialog).getByText('지금 보낼 상품 66개, 기다릴 상품 33개')
    ).toBeTruthy();
    expect(
      within(dialog).getByText(
        '지금 재고로는 상자 33개가 66개로 나뉘어 송장도 66장 필요합니다.'
      )
    ).toBeTruthy();
  });

  const waitStock = (skuId: string, inTransit: number) => ({
    skuId,
    onHand: 0,
    reservedByOthers: 0,
    available: 0,
    incoming: {
      inTransit,
      inTransitEta: inTransit > 0 ? '2099-01-05' : null,
      ordered: 0,
      inboundShipment: 0,
      inboundShipmentEta: null,
    },
    elsewhere: { onHand: 0, ordered: 0, orderedEta: null },
  });

  function partialBoxes() {
    const box = (
      id: string,
      orderNos: string[],
      skus: [string, number][]
    ): PreparationShipmentDto => ({
      shipmentId: id,
      orderNos,
      itemSummary: '상품',
      allocationTier: 'normal' as const,
      fulfillmentOrderIds: [],
      totalQty: 2,
      single: false,
      reason: null,
      lines: skus.map(([sku, inTransit]) => ({
        name: `상품 ${sku}`,
        qty: 2,
        reservedQty: 1,
        stock: waitStock(sku, inTransit),
      })),
    });
    const bucket = mockSummary.buckets.find(
      (entry) => entry.bucket === 'partial'
    );

    if (!bucket) throw new Error('Missing partial bucket');

    bucket.shipments = [
      box('p1', ['1'], [['A', 0]]),
      box(
        'p2',
        ['2'],
        [
          ['A', 0],
          ['B', 4],
        ]
      ),
      box('p3', ['3', '4'], [['A', 0]]),
    ];
    bucket.count = 3;
  }

  const openSplitConfirm = async () => {
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );

    return screen.getByRole('alertdialog');
  };

  it('나누기 확인 창은 예정이 지난 발주를 앞날의 발주보다 뒤에 두고, 모자란 수량을 함께 보인다', async () => {
    partialBoxes();
    const bucket = mockSummary.buckets.find(
      (entry) => entry.bucket === 'partial'
    );
    const [first] = bucket?.shipments ?? [];

    if (!bucket || !first) throw new Error('Missing partial bucket');

    const line = (sku: string, orderedEta: string) => ({
      name: `상품 ${sku}`,
      qty: 2,
      reservedQty: 1,
      stock: {
        ...waitStock(sku, 0),
        waiting: 9,
        incoming: { ...waitStock(sku, 0).incoming, ordered: 6, orderedEta },
      },
    });

    bucket.shipments = [
      { ...first, lines: [line('A', '2020-01-05'), line('B', '2099-01-05')] },
    ];
    bucket.count = 1;
    render(<OutboundPreparationTemplate />);

    const dialog = await openSplitConfirm();

    expect(
      within(within(dialog).getByRole('list', { name: '기다릴 상품' }))
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '상품 B상자 1개에서 1개 기다림이 창고로 올 것: 발주 6개(1월 5일 입고 예정) · 모두 9개 기다려 3개 모자라요1건 빼기',
      '상품 A상자 1개에서 1개 기다림이 창고로 올 것: 발주 6개(1월 5일 예정이 지났어요) · 모두 9개 기다려 3개 모자라요1건 빼기',
    ]);
  });

  it('나누기 확인 창에서 먼저 들어올 상품의 상자를 빼면 남은 상자만 나누고, 묶음 상자는 보내지 않는다', async () => {
    partialBoxes();
    mockSplit.mockResolvedValueOnce({ succeeded: ['p1'], failed: [] });
    render(<OutboundPreparationTemplate />);

    const dialog = await openSplitConfirm();
    const waiting = within(dialog).getByRole('list', { name: '기다릴 상품' });

    // 들어올 예정이 있는 상품이 먼저, 묶음 상자의 몫은 세지 않는다
    expect(
      within(waiting)
        .getAllByRole('listitem')
        .map((item) => item.textContent)
    ).toEqual([
      '상품 B상자 1개에서 1개 기다림이 창고로 올 것: 이동 중 4개(1월 5일 도착 예정)1건 빼기',
      '상품 A상자 2개에서 2개 기다림들어올 예정이 없어요 — 발주하거나 다른 창고에서 옮겨 와야 해요2건 빼기',
    ]);
    expect(
      within(dialog).getByRole('link', { name: '#3, #4' }).getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=p3');

    await userEvent.click(
      within(dialog).getByRole('button', { name: '상품 B 기다리는 1건 빼기' })
    );

    expect(within(dialog).getByText('부분출고 1건을 나눌까요?')).toBeTruthy();
    expect(
      within(dialog).getByText(
        '지금 재고로는 상자 1개가 2개로 나뉘어 송장도 2장 필요합니다.'
      )
    ).toBeTruthy();
    expect(
      within(dialog).getByText('1건은 나누지 않고 부분출고에 그대로 둡니다.')
    ).toBeTruthy();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '나누기' })
    );
    await waitFor(() => expect(mockSplit).toHaveBeenCalledTimes(1));
    expect(mockSplit.mock.calls[0][0].data.shipmentIds).toEqual(['p1']);
  });

  it('뺀 상자는 되돌릴 수 있고, 다 빼면 나누기를 누를 수 없다', async () => {
    partialBoxes();
    render(<OutboundPreparationTemplate />);

    const dialog = await openSplitConfirm();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '상품 A 기다리는 2건 빼기' })
    );
    expect(
      within(dialog)
        .getByRole('button', { name: '나누기' })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(within(dialog).queryByText(/송장도/)).toBeNull();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '뺀 상자 되돌리기' })
    );
    expect(within(dialog).getByText('부분출고 2건을 나눌까요?')).toBeTruthy();
  });

  it('창을 열어 둔 사이 새로 들어온 상자는 나누지 않고, 실패해 다시 열어도 뺀 상자는 빠져 있다', async () => {
    partialBoxes();
    mockSplit.mockRejectedValueOnce({ response: { status: 409 } });
    const { rerender } = render(<OutboundPreparationTemplate />);

    const dialog = await openSplitConfirm();

    await userEvent.click(
      within(dialog).getByRole('button', { name: '상품 B 기다리는 1건 빼기' })
    );

    const bucket = mockSummary.buckets.find(
      (entry) => entry.bucket === 'partial'
    );
    bucket?.shipments.push({ ...bucket.shipments[0], shipmentId: 'p4' });
    rerender(<OutboundPreparationTemplate />);
    await userEvent.click(
      within(dialog).getByRole('button', { name: '나누기' })
    );
    await waitFor(() => expect(mockSplit).toHaveBeenCalledTimes(1));
    expect(mockSplit.mock.calls[0][0].data.shipmentIds).toEqual(['p1']);
    await waitFor(() => expect(toast.error).toHaveBeenCalled());

    const again = await openSplitConfirm();

    expect(within(again).getByText('부분출고 1건을 나눌까요?')).toBeTruthy();
    expect(within(again).queryByText('상품 B')).toBeNull();
  });

  it('나눈 뒤 결과 창에서 나눈 상자만 골라 출고 준비를 이어 간다', async () => {
    mockSplit.mockResolvedValueOnce({
      succeeded: ['partial-1', 'partial-2'],
      failed: [],
    });
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('부분출고').getByRole('button', { name: '내역보기' })
    );
    await userEvent.click(screen.getByLabelText('전체 선택'));
    await userEvent.click(screen.getByLabelText('#AY-partial-1 선택'));
    await userEvent.click(screen.getByLabelText('#AY-partial-2 선택'));
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));
    await userEvent.click(
      await screen.findByRole('button', { name: '지금 보낼 상자 송장 발급' })
    );

    expect(screen.getByText('완전출고 2건의 송장을 발급할까요?')).toBeTruthy();
    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRefetch).not.toHaveBeenCalled();
    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual([
      'partial-1',
      'partial-2',
    ]);
  });

  it('한 건도 나누지 못하면 이어 갈 단추 없이 실패 건수만 보여 준다', async () => {
    mockSplit.mockResolvedValueOnce({
      succeeded: [],
      failed: [{ shipmentId: 'partial-1', message: '실패' }],
    });
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));

    const dialog = await screen.findByRole('dialog', {
      name: '상자를 나누지 못했습니다',
    });

    expect(within(dialog).getByText('1건은 나누지 못했습니다')).toBeTruthy();
    expect(
      within(dialog).queryByRole('button', { name: '지금 보낼 상자 송장 발급' })
    ).toBeNull();
  });

  it('나눈 뒤 결과 창에서 기다릴 상자가 있는 출고불가 내역을 연다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));
    await userEvent.click(
      await screen.findByRole('button', { name: '기다릴 상자 보기' })
    );

    expect(screen.getByRole('region', { name: '출고불가 내역' })).toBeTruthy();
  });

  it('분할 뒤 새 요약의 완전출고 원본으로 출고 준비를 시작한다', async () => {
    mockSummary.buckets[0] = {
      ...mockSummary.buckets[0],
      count: 0,
      shipments: [],
    };
    mockSplit.mockImplementationOnce(async () => {
      mockSummary = {
        ...mockSummary,
        buckets: mockSummary.buckets.map((bucket) =>
          bucket.bucket === 'ready'
            ? {
                ...bucket,
                count: 1,
                shipments: shipments('partial', 1),
              }
            : bucket
        ),
      };

      return { succeeded: ['partial-1'], failed: [] };
    });
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));
    await userEvent.click(await screen.findByRole('button', { name: '닫기' }));
    await waitFor(() => expect(row('완전출고').getByText('1장')).toBeTruthy());
    await start();

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual(['partial-1']);
  });

  it('합치기 권한 없이도 체크한 상자를 확인 후 따로 출고 준비한다', async () => {
    mockConsolidationAllowed = false;
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );
    for (const no of [2, 3, 4]) {
      await userEvent.click(screen.getByLabelText(`#AY-mergeable-${no} 선택`));
    }
    expect(screen.queryByRole('button', { name: '합치기' })).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: '고른 3건 따로 보내기' })
    );

    expect(
      screen.getByText('합칠 수 있는 3건의 송장을 따로 발급할까요?')
    ).toBeTruthy();
    expect(mockRun).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRun.mock.calls[0][0]).toMatchObject({
      shipmentIds: ['mergeable-2', 'mergeable-3', 'mergeable-4'],
      pickingMethod: 'total_picking',
      warehouseId: 'w1',
    });
  });

  it('같은 주문을 나눈 상자는 몫을 보여 주고 따로 보낸 결과에서도 구분한다', async () => {
    const mergeable = mockSummary.buckets.find(
      (bucket) => bucket.bucket === 'mergeable'
    );

    if (!mergeable) {
      throw new Error('Missing mergeable bucket');
    }

    mergeable.count = 2;
    mergeable.shipments = ['split-a', 'split-b'].map((id, index) => ({
      shipmentId: id,
      orderNos: ['AY-SPLIT'],
      itemSummary: '상품',
      allocationTier: 'normal' as const,
      fulfillmentOrderIds: [],
      totalQty: 1,
      single: true,
      reason: null,
      split: { boxQty: 1, orderQty: 2, boxNo: index + 1, boxCount: 2 },
    }));
    mockRun.mockResolvedValueOnce(
      result({
        planned: 2,
        waybilled: 1,
        joined: 1,
        total: 2,
        failures: [
          {
            shipmentId: 'split-b',
            stage: 'waybill',
            message: '한진 주소 확인 불가',
            retryable: true,
          },
        ],
      })
    );
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );

    expect(screen.getByText('나눈 상자 1/2 · 주문 2개 중 1개')).toBeTruthy();
    expect(screen.getByText('나눈 상자 2/2 · 주문 2개 중 1개')).toBeTruthy();

    await userEvent.click(screen.getByLabelText('전체 선택'));
    await userEvent.click(
      screen.getByRole('button', { name: '고른 2건 따로 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    const failure = (await screen.findByText('한진 주소 확인 불가'))
      .parentElement;

    expect(failure?.textContent).toContain('나눈 상자 2/2 · 주문 2개 중 1개');
  });

  it('출고 권한이 없으면 따로 보내기를 숨긴다', async () => {
    mockAllowed = false;
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );

    expect(screen.queryByRole('button', { name: /따로 보내기/ })).toBeNull();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('합칠 주문 있음은 아무것도 고르지 않은 채 열고, 합치러 가기를 먼저 둔다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );

    expect(screen.getByText('합칠 주문 있음 내역 · 0건 선택')).toBeTruthy();
    expect(
      screen.getByLabelText('#AY-mergeable-1 선택').getAttribute('aria-checked')
    ).toBe('false');
    expect(
      screen.getByRole('link', { name: '합치러 가기' }).getAttribute('href')
    ).toBe('/order/consolidation?warehouseId=w1');
    const separately = screen.getByRole('button', {
      name: '고른 0건 따로 보내기',
    });
    expect((separately as HTMLButtonElement).disabled).toBe(true);

    await userEvent.click(screen.getByLabelText('#AY-mergeable-2 선택'));

    expect(
      (
        screen.getByRole('button', {
          name: '고른 1건 따로 보내기',
        }) as HTMLButtonElement
      ).disabled
    ).toBe(false);
  });

  it('합칠 주문의 각 줄에서 묶음 시트를 연다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );
    await userEvent.click(screen.getAllByRole('button', { name: '합치기' })[1]);

    expect(
      within(screen.getByRole('dialog', { name: '묶음' })).getByText(
        'mergeable-2'
      )
    ).toBeTruthy();
  });

  it('정보 부족은 사유와 상자 상세 링크를 보여 준다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('정보 부족').getByRole('button', { name: '내역보기' })
    );

    expect(screen.getAllByText('배송 정보가 부족해요')).toHaveLength(2);
    expect(
      screen.getAllByRole('link', { name: '상자 상세' })[0].getAttribute('href')
    ).toBe('/order/fulfillments?shipmentId=needs_info-1');
  });

  it('이어서 처리에서는 해당 상자들만 실행한다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getByRole('button', { name: '이어서 송장 발급' })
    );
    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual([
      'resume-1',
      'resume-2',
      'resume-3',
    ]);
  });

  it('멀티오더는 양의 정수 카트 용량을 요구한다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(screen.getByRole('combobox', { name: '피킹 방식' }));
    await userEvent.click(screen.getByRole('option', { name: /멀티오더/ }));
    const capacity = screen.getByRole('spinbutton', { name: '카트 용량' });
    fireEvent.change(capacity, { target: { value: '2.5' } });
    expect(
      row('완전출고')
        .getByRole('button', { name: '송장 발급' })
        .hasAttribute('disabled')
    ).toBe(true);
    fireEvent.change(capacity, { target: { value: '40' } });
    await start();

    expect(mockRun.mock.calls[0][0]).toMatchObject({
      pickingMethod: 'multi_order',
      cartCapacity: 40,
    });
  });

  it('재시도 중 안내를 표시하고 중복 시작과 닫기를 막는다', async () => {
    let finish!: (progress: PreparationProgress) => void;
    mockRun.mockImplementationOnce(({ onProgress }) => {
      onProgress(result({ retrying: true, batchId: null, batchName: null }));

      return new Promise((resolve) => {
        finish = resolve;
      });
    });
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      screen.getByText('연결이 잠깐 끊겨 다시 시도하고 있습니다.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '시작' })).toBeNull();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeTruthy();
    finish(result());
    await screen.findByRole('link', { name: '출고 진행 열기' });
  });

  it.each(['success', 'error'])(
    '실행 중 언마운트 후 진행·완료(%s) 상태를 갱신하지 않고 재진입한 실행과 분리한다',
    async (outcome) => {
      const useState = React.useState;
      const setters: jest.Mock[] = [];
      const stateSpy = jest
        .spyOn(React, 'useState')
        .mockImplementation((initial?: unknown) => {
          const [value, setValue] = useState(initial);
          const setter = jest.fn(setValue);

          setters.push(setter);

          return [value, setter];
        });

      let finish!: (progress: PreparationProgress) => void;
      let fail!: (error: Error) => void;

      mockRun.mockImplementationOnce(
        () =>
          new Promise((resolve, reject) => {
            finish = resolve;
            fail = reject;
          })
      );

      try {
        const { unmount } = render(<OutboundPreparationTemplate />);
        await start();

        const { onProgress, assertActive } = mockRun.mock.calls[0][0];
        expect(assertActive).not.toThrow();
        unmount();
        stateSpy.mockRestore();

        for (const setter of setters) {
          setter.mockClear();
        }

        expect(assertActive).toThrow('화면을 떠나 송장 발급을 중단했습니다.');
        render(<OutboundPreparationTemplate />);
        await start();
        expect(mockRun.mock.calls[1][0].assertActive).not.toThrow();

        await act(async () => {
          onProgress(result({ planned: 0, waybilled: 0, joined: 0 }));

          if (outcome === 'success') {
            finish(result());
          } else {
            fail(new Error('network'));
          }
        });

        for (const setter of setters) {
          expect(setter).not.toHaveBeenCalled();
        }

        expect(toast.error).not.toHaveBeenCalled();
        expect(screen.getByText(/상자 확정 35\/35/)).toBeTruthy();
        expect(mockRun).toHaveBeenCalledTimes(2);
      } finally {
        stateSpy.mockRestore();
      }
    }
  );

  it('조회 실패면 이전 데이터로 쓰지 않고 오류와 다시 불러오기를 보여 준다', async () => {
    mockError = true;
    render(<OutboundPreparationTemplate />);

    expect(
      screen.getByText('송장 출력 내역을 불러오지 못했습니다.')
    ).toBeTruthy();
    expect(screen.queryByRole('button', { name: '송장 발급' })).toBeNull();
    await userEvent.click(
      screen.getByRole('button', { name: '다시 불러오기' })
    );
    expect(mockRefetch).toHaveBeenCalled();
  });
  it('요약이 다시 조회돼도 실패 주문번호와 다른 실패를 유지한다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        planned: 34,
        waybilled: 33,
        joined: 33,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'plan',
            message: '계획 실패',
            retryable: true,
          },
          {
            shipmentId: 'ready-2',
            stage: 'waybill',
            message: '송장 실패',
            retryable: true,
          },
        ],
      })
    );
    mockRun.mockResolvedValueOnce(
      result({ planned: 1, waybilled: 1, joined: 1, total: 1, batchName: null })
    );
    const { rerender } = render(<OutboundPreparationTemplate />);
    await start();

    mockSummary = { ...mockSummary, buckets: [] };
    rerender(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getAllByRole('button', { name: '다시 시도' })[0]
    );

    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: '다시 시도' })).toHaveLength(
        1
      )
    );
    expect(screen.getByText('#AY-ready-2')).toBeTruthy();
    expect(screen.getByText('송장 실패')).toBeTruthy();
    expect(screen.getByText(/상자 확정 35\/35/)).toBeTruthy();
    expect(screen.getByText(/송장 발급 34\/35/)).toBeTruthy();
    expect(screen.getByText(/출고 배치에 담기 34\/35/)).toBeTruthy();
  });

  it('모든 분류가 0건이면 기능 버튼을 끈다', () => {
    mockSummary = { ...mockSummary, awaitingMatchingCount: 0, buckets: [] };
    render(<OutboundPreparationTemplate />);

    expect(screen.getAllByRole('table')[0].querySelectorAll('a')).toHaveLength(
      0
    );

    for (const button of within(screen.getAllByRole('table')[0]).getAllByRole(
      'button'
    )) {
      expect(button.hasAttribute('disabled')).toBe(true);
    }
  });

  it('확인 창이 열린 뒤 권한을 잃으면 시작을 숨긴다', async () => {
    const { rerender } = render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('완전출고').getByRole('button', { name: '송장 발급' })
    );
    mockAllowed = false;
    rerender(<OutboundPreparationTemplate />);

    expect(screen.queryByRole('button', { name: '시작' })).toBeNull();
    expect(mockRun).not.toHaveBeenCalled();
  });

  it('분할 통신 실패는 같은 멱등 키로 자동 재시도한다', async () => {
    jest.useFakeTimers();
    const user = userEvent.setup({ advanceTimers: jest.advanceTimersByTime });

    try {
      mockSplit.mockRejectedValueOnce(new Error('network'));
      render(<OutboundPreparationTemplate />);
      await user.click(
        screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
      );
      await user.click(screen.getByRole('button', { name: '나누기' }));
      await act(() => jest.advanceTimersByTimeAsync(2000));

      await waitFor(() =>
        expect(
          screen.getByRole('dialog', { name: '1건을 나눴습니다' })
        ).toBeTruthy()
      );
      expect(mockSplit).toHaveBeenCalledTimes(2);
      expect(mockSplit.mock.calls[1][0]).toEqual(mockSplit.mock.calls[0][0]);
      expect(mockKeyCounter).toBe(1);
      expect(toast.error).not.toHaveBeenCalled();
    } finally {
      jest.useRealTimers();
    }
  });

  it('송장 실패 상자가 재시도 중 계획 단계에서 실패해도 완료 건수를 중복 합산하지 않는다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 34,
        joined: 34,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'waybill',
            message: '송장 실패',
            retryable: true,
          },
        ],
      })
    );
    mockRun.mockResolvedValueOnce(
      result({
        planned: 0,
        waybilled: 0,
        joined: 0,
        total: 1,
        batchName: null,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'plan',
            message: '계획 재확인 실패',
            retryable: true,
          },
        ],
      })
    );
    mockRun.mockResolvedValueOnce(
      result({ planned: 1, waybilled: 1, joined: 1, total: 1, batchName: null })
    );
    render(<OutboundPreparationTemplate />);
    await start();
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));
    await screen.findByText('계획 재확인 실패');
    await userEvent.click(screen.getByRole('button', { name: '다시 시도' }));

    await waitFor(() => expect(mockRun).toHaveBeenCalledTimes(3));
    expect(screen.getByText(/상자 확정 35\/35/)).toBeTruthy();
    expect(screen.getByText(/송장 발급 35\/35/)).toBeTruthy();
  });

  it('분할 요청이 확정 거절되면 같은 선택에도 새 멱등 키를 쓴다', async () => {
    mockSplit.mockRejectedValueOnce({ response: { status: 409 } });
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));
    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith('상자를 나누지 못했습니다.')
    );
    await userEvent.click(
      screen.getByRole('button', { name: '있는 것만 먼저 보내기' })
    );
    await userEvent.click(screen.getByRole('button', { name: '나누기' }));

    expect(mockSplit.mock.calls[1][0].idempotencyKey).not.toBe(
      mockSplit.mock.calls[0][0].idempotencyKey
    );
  });
});

describe('묶음 결과에서 넘어온 상자', () => {
  it('넘어온 상자 하나만 담은 확인 창을 열고 주소에서 상자를 지운다', async () => {
    mockParams = new URLSearchParams({ warehouseId: 'w1', prepare: 'ready-5' });
    render(<OutboundPreparationTemplate />);

    expect(
      await screen.findByText('완전출고 1건의 송장을 발급할까요?')
    ).toBeTruthy();
    expect(mockReplace).toHaveBeenCalledWith(
      '/order/waybill-issue?warehouseId=w1'
    );

    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual(['ready-5']);
  });

  it('창고 목록보다 요약이 먼저 와도 창고를 읽은 뒤 확인 창을 연다', async () => {
    mockWarehousesLoaded = false;
    mockParams = new URLSearchParams({ warehouseId: 'w1', prepare: 'ready-5' });
    const { rerender } = render(<OutboundPreparationTemplate />);

    expect(screen.queryByText(/피킹 방식을 확인한 뒤/)).toBeNull();
    expect(screen.queryByText(/송장을 발급할까요/)).toBeNull();
    // 처리하기 전에는 주소의 상자를 지우지 않는다(새로고침하면 다시 찾는다)
    expect(mockReplace).not.toHaveBeenCalled();

    mockWarehousesLoaded = true;
    rerender(<OutboundPreparationTemplate />);

    expect(
      await screen.findByText('완전출고 1건의 송장을 발급할까요?')
    ).toBeTruthy();
    expect(screen.queryByText(/피킹 방식을 확인한 뒤/)).toBeNull();
  });

  it('바로 준비할 수 없는 분류면 그 내역에서 상자만 골라 두고 이유를 알린다', async () => {
    mockParams = new URLSearchParams({ prepare: 'partial-2' });
    render(<OutboundPreparationTemplate />);

    expect(
      await screen.findByText(
        '이 상자는 부분출고 내역에 있어 바로 송장을 발급할 수 없습니다. 내역에서 이 상자만 선택했습니다.'
      )
    ).toBeTruthy();
    expect(screen.queryByText(/송장을 발급할까요/)).toBeNull();
    expect(
      screen.getByLabelText('#AY-partial-2 선택').getAttribute('aria-checked')
    ).toBe('true');
    expect(checkedRows()).toHaveLength(1);
  });

  it('넘어온 상자가 별도인쇄건이면 별도인쇄건 탭으로 옮겨 연다', async () => {
    mockSummary.buckets[0].shipments[0].apartReasons = ['sample'];
    mockParams = new URLSearchParams({
      prepare: mockSummary.buckets[0].shipments[0].shipmentId,
    });

    render(<OutboundPreparationTemplate />);

    expect(await screen.findByText(/송장을 발급할까요/)).toBeTruthy();
    expect(
      // 확인 창이 열려 뒤 화면은 접근성 트리에서 숨는다
      screen
        .getByRole('tab', { name: '별도인쇄건', hidden: true })
        .getAttribute('aria-selected')
    ).toBe('true');
    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenLastCalledWith(
      'w1',
      true,
      'always',
      { ...DEFAULT_SEARCH, kind: 'apart' }
    );
  });

  it('넘어온 별도인쇄건 상자가 확인이 필요한 상자면 그 줄이 있는 일반건 탭에 둔다', async () => {
    const resume = mockSummary.buckets.find(
      ({ bucket }) => bucket === 'resume'
    );

    if (!resume) {
      throw new Error('Missing resume bucket');
    }

    resume.shipments[0].apartReasons = ['damaged'];
    mockParams = new URLSearchParams({
      prepare: resume.shipments[0].shipmentId,
    });

    render(<OutboundPreparationTemplate />);

    expect(await screen.findByText(/송장을 발급할까요/)).toBeTruthy();
    expect(
      screen
        .getByRole('tab', { name: '일반건', hidden: true })
        .getAttribute('aria-selected')
    ).toBe('true');
  });

  it('목록에 없는 상자면 검색 조건을 풀어 다시 찾고, 그래도 없으면 찾지 못했다고 알리고 아무것도 열지 않는다', async () => {
    mockParams = new URLSearchParams({ prepare: 'gone' });
    render(<OutboundPreparationTemplate />);

    expect(
      await screen.findByText(/송장 출력 목록에서 이 상자를 찾지 못했습니다/)
    ).toBeTruthy();
    // 넘어온 상자를 찾는 동안은 탭 조건도 풀고 두 탭을 다 읽는다
    expect(jest.mocked(useOutboundPreparationSummary)).toHaveBeenCalledWith(
      'w1',
      true,
      'always',
      {}
    );
    expect(
      screen.getByRole<HTMLInputElement>('radio', { name: '임의기간' }).checked
    ).toBe(true);
    expect(screen.queryByText(/송장을 발급할까요/)).toBeNull();
  });

  it('들어올 때 요약을 다시 읽고, 다 읽은 요약에서 넘어온 상자를 찾는다', async () => {
    const before = mockSummary;
    const after = {
      ...before,
      buckets: before.buckets.map((entry) =>
        entry.bucket === 'ready'
          ? {
              ...entry,
              count: entry.count + 1,
              shipments: [
                ...entry.shipments,
                { ...entry.shipments[0], shipmentId: 'merged' },
              ],
            }
          : entry
      ),
    };
    let fetching = true;
    const original = jest
      .mocked(useOutboundPreparationSummary)
      .getMockImplementation();
    jest.mocked(useOutboundPreparationSummary).mockImplementation(
      () =>
        ({
          data: fetching ? before : after,
          isError: false,
          isLoading: false,
          isFetching: fetching,
          refetch: mockRefetch,
        }) as unknown as ReturnType<typeof useOutboundPreparationSummary>
    );
    try {
      mockParams = new URLSearchParams({
        warehouseId: 'w1',
        prepare: 'merged',
      });

      const { rerender } = render(<OutboundPreparationTemplate />);

      // 넘어온 상자를 찾는 동안은 두 탭을 다 읽는다
      expect(useOutboundPreparationSummary).toHaveBeenCalledWith(
        'w1',
        true,
        'always',
        toPreparationSearch(defaultSearchForm())
      );
      expect(screen.queryByText(/찾지 못했어요/)).toBeNull();

      fetching = false;
      rerender(<OutboundPreparationTemplate />);

      expect(
        await screen.findByText('완전출고 1건의 송장을 발급할까요?')
      ).toBeTruthy();
      expect(screen.queryByText(/찾지 못했어요/)).toBeNull();
    } finally {
      jest.mocked(useOutboundPreparationSummary).mockImplementation(original);
    }
  });

  it('이 화면에서 합친 상자도 시트를 닫고 그 상자만 준비한다', async () => {
    render(<OutboundPreparationTemplate />);
    await userEvent.click(
      row('합칠 주문 있음').getByRole('button', { name: '내역보기' })
    );
    await userEvent.click(screen.getAllByRole('button', { name: '합치기' })[0]);
    await userEvent.click(
      screen.getByRole('button', { name: '이 상자 송장 발급' })
    );

    expect(screen.queryByRole('dialog', { name: '묶음' })).toBeNull();
    expect(
      await screen.findByText('완전출고 1건의 송장을 발급할까요?')
    ).toBeTruthy();

    await userEvent.click(screen.getByRole('button', { name: '시작' }));

    expect(mockRun.mock.calls[0][0].shipmentIds).toEqual(['ready-2']);
  });
});

describe('현장에 넘길 배치', () => {
  const handoff = () =>
    screen.findByRole('region', { name: '현장에 넘길 배치' });
  const joinFailure = () =>
    result({
      joined: 34,
      failures: [
        {
          shipmentId: 'ready-1',
          stage: 'join',
          message: '응답이 없어요',
          retryable: true,
        },
      ],
    });
  const deferred = () => {
    let resolve: (value: MockBatch) => void = () => undefined;
    const promise = new Promise<MockBatch>((done) => {
      resolve = done;
    });

    return { promise, resolve };
  };

  it('완료 창에 배치 이름·물류앱 코드와 현장 순서를 보여 준다', async () => {
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    await waitFor(() =>
      expect(
        within(batch).getByText('물류앱 코드').nextElementSibling?.textContent
      ).toBe('OB-1A2B3C4D5E6F')
    );
    expect(within(batch).getByText('11/05 토탈피킹 #1')).toBeTruthy();
    expect(within(batch).getByText('35상자')).toBeTruthy();
    expect(steps(batch)).toEqual([
      '물류앱 «1 발송» 화면 위쪽 «배치 현황»에서 OB-1A2B3C4D5E6F 를 선택하십시오.',
      '«배치 시작»을 누르십시오. 송장이 이어서 인쇄됩니다.',
      '나온 송장을 상자에 붙이십시오. 안 나왔으면 «송장 일괄 출력»을 누르십시오.',
      '«발송 화면으로»를 눌러 송장을 스캔하고 상품을 검수하십시오.',
    ]);
    expect(mockLoadBatch).toHaveBeenCalledTimes(1);
    expect(mockLoadBatch).toHaveBeenCalledWith('batch-1');
  });

  it('준비하지 못한 상자는 배치에 담기지 않았다고 따로 알린다', async () => {
    mockLoadBatch.mockResolvedValue(
      batchData(
        {},
        Array.from({ length: 34 }, (_, index) => `ready-${index + 2}`)
      )
    );
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 34,
        joined: 34,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'waybill',
            message: '한진 주소 확인 불가',
            retryable: true,
          },
        ],
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(await within(await handoff()).findByText('34상자')).toBeTruthy();
    expect(
      await screen.findByText(
        '1상자는 준비하지 못했습니다. 이 배치에 담기지 않았으니 현장에 넘기지 마십시오.'
      )
    ).toBeTruthy();
  });

  it('응답을 못 받았지만 배치에 들어간 상자는 넘기지 말라고 하지 않는다', async () => {
    mockLoadBatch.mockResolvedValue(batchData());
    mockRun.mockResolvedValueOnce(joinFailure());
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText(
        '응답을 받지 못한 1상자도 배치에 들어가 있습니다.'
      )
    ).toBeTruthy();
    expect(within(await handoff()).getByText('35상자')).toBeTruthy();
    expect(
      screen.getByText('응답은 받지 못했지만 이 상자는 배치에 들어가 있습니다.')
    ).toBeTruthy();
    expect(screen.getByText('35상자 송장 발급 완료')).toBeTruthy();
    expect(screen.queryByText(/현장에 넘기지 마세요/)).toBeNull();
  });

  it('담기 응답을 모두 잃어도 배치에서 확인한 상자로 제목과 수량을 맞춘다', async () => {
    mockLoadBatch.mockResolvedValue(batchData());
    mockRun.mockResolvedValueOnce(
      result({
        joined: 0,
        failures: Array.from({ length: 35 }, (_, index) => ({
          shipmentId: `ready-${index + 1}`,
          stage: 'join' as const,
          message: '응답이 없어요',
          retryable: true,
        })),
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(await screen.findByText('35상자 송장 발급 완료')).toBeTruthy();
    expect(screen.getByText(/출고 배치에 담기 35\/35/)).toBeTruthy();
    expect(steps(await handoff())).toHaveLength(4);
    expect(
      screen.queryByText(
        '출고 배치에 담긴 상자가 없습니다. 현장에 넘길 것이 없습니다.'
      )
    ).toBeNull();
  });

  it('배치를 확인하기 전에는 담기 실패를 단정하지 않고 순서도 보이지 않는다', async () => {
    mockLoadBatch.mockReturnValue(new Promise(() => undefined));
    mockRun.mockResolvedValueOnce(joinFailure());
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    expect(within(batch).getByText('불러오는 중…')).toBeTruthy();
    expect(steps(batch)).toEqual([]);
    expect(
      screen.getByText(
        '1상자는 준비하지 못했습니다. 배치에 담겼는지는 출고 진행 열기에서 확인하십시오.'
      )
    ).toBeTruthy();
  });

  it('다시 시도 전에 시작한 배치 확인 응답이 늦게 와도 버린다', async () => {
    const first = deferred();
    const second = deferred();
    mockLoadBatch
      .mockReturnValueOnce(first.promise)
      .mockReturnValueOnce(second.promise);
    mockRun.mockResolvedValueOnce(joinFailure());
    mockRun.mockResolvedValueOnce(
      result({ planned: 1, waybilled: 1, joined: 1, total: 1, batchName: null })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    await userEvent.click(
      await screen.findByRole('button', { name: '다시 시도' })
    );
    await waitFor(() => expect(mockLoadBatch).toHaveBeenCalledTimes(2));
    await act(async () => {
      second.resolve(
        batchData({ status: 'picking', startedAt: '2026-11-05T01:00:00.000Z' })
      );
    });
    await act(async () => {
      first.resolve(batchData());
    });

    expect(steps(await handoff())[1]).toBe(
      '이미 작업을 시작한 배치입니다. 바뀐·미출력 송장만 다시 버튼으로 새로 담은 상자의 송장을 뽑아 붙이십시오.'
    );
  });

  it('배치를 못 불러오면 다시 불러오기로 다시 확인한다', async () => {
    mockLoadBatch
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(batchData());
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    await within(batch).findByText('불러오지 못했습니다');
    expect(within(batch).getByText('11/05 토탈피킹 #1')).toBeTruthy();
    expect(steps(batch)).toEqual([]);
    await userEvent.click(
      within(batch).getByRole('button', { name: '다시 불러오기' })
    );

    await waitFor(() => expect(steps(batch)).toHaveLength(4));
    expect(mockLoadBatch).toHaveBeenCalledTimes(2);
  });

  it('담기 응답을 모두 잃고 배치 확인도 실패하면 다시 불러오기로 확인한다', async () => {
    mockLoadBatch
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce(batchData());
    mockRun.mockResolvedValueOnce(
      result({
        joined: 0,
        failures: Array.from({ length: 35 }, (_, index) => ({
          shipmentId: `ready-${index + 1}`,
          stage: 'join' as const,
          message: '응답이 없어요',
          retryable: true,
        })),
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    await within(batch).findByText('불러오지 못했습니다');
    expect(within(batch).getByText('확인하지 못했습니다')).toBeTruthy();
    expect(steps(batch)).toEqual([]);
    await userEvent.click(
      within(batch).getByRole('button', { name: '다시 불러오기' })
    );

    await waitFor(() => expect(steps(batch)).toHaveLength(4));
    expect(within(batch).getByText('35상자')).toBeTruthy();
    expect(screen.getByText('35상자 송장 발급 완료')).toBeTruthy();
  });

  it('다시 시도가 실패해도 배치를 다시 확인해 안내를 되살린다', async () => {
    mockRun.mockResolvedValueOnce(joinFailure());
    mockRun.mockRejectedValueOnce(new Error('offline'));
    mockLoadBatch.mockResolvedValue(batchData());
    render(<OutboundPreparationTemplate />);
    await start();

    await userEvent.click(
      await screen.findByRole('button', { name: '다시 시도' })
    );

    await waitFor(() => expect(mockLoadBatch).toHaveBeenCalledTimes(2));
    await waitFor(async () => expect(steps(await handoff())).toHaveLength(4));
  });

  it('이미 작업을 시작한 배치면 작업 시작 단계를 빼고 안내한다', async () => {
    mockLoadBatch.mockResolvedValue(
      batchData({ status: 'picking', startedAt: '2026-11-05T01:00:00.000Z' })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    await waitFor(() =>
      expect(steps(batch)).toEqual([
        '물류앱 «1 발송» 화면 위쪽 «배치 현황»에서 OB-1A2B3C4D5E6F 를 선택하십시오.',
        '이미 작업을 시작한 배치입니다. 바뀐·미출력 송장만 다시 버튼으로 새로 담은 상자의 송장을 뽑아 붙이십시오.',
        '«발송 화면으로»를 눌러 송장을 스캔하고 상품을 검수하십시오.',
      ])
    );
  });

  it('출고를 마친 배치면 순서 대신 새로 준비하라고 안내한다', async () => {
    mockLoadBatch.mockResolvedValue(batchData({ status: 'completed' }));
    render(<OutboundPreparationTemplate />);
    await start();

    const batch = await handoff();
    expect(
      await within(batch).findByText(
        '이 배치는 이미 출고를 마쳤습니다. 남은 상자는 송장 출력에서 새로 준비하십시오.'
      )
    ).toBeTruthy();
    expect(steps(batch)).toEqual([]);
  });

  it('상자가 모두 빠져 취소된 배치도 취소 안내를 보여 준다', async () => {
    mockLoadBatch.mockResolvedValue(
      batchData({
        status: 'canceled',
        startedAt: '2026-11-05T01:00:00.000Z',
        workItems: Array.from({ length: 35 }, (_, index) => ({
          shipmentId: `ready-${index + 1}`,
          status: 'excluded',
        })),
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText(
        '이 배치는 취소됐습니다. 남은 상자는 송장 출력에서 새로 준비하십시오.'
      )
    ).toBeTruthy();
    expect(steps(await handoff())).toEqual([]);
  });

  it('배치에 담은 상자가 없으면 배치를 확인하지 않고 현장 안내도 보이지 않는다', async () => {
    mockRun.mockResolvedValueOnce(
      result({
        waybilled: 0,
        joined: 0,
        batchId: null,
        batchName: null,
        failures: [
          {
            shipmentId: 'ready-1',
            stage: 'waybill',
            message: '송장 실패',
            retryable: true,
          },
        ],
      })
    );
    render(<OutboundPreparationTemplate />);
    await start();

    expect(
      await screen.findByText(
        '출고 배치에 담긴 상자가 없습니다. 현장에 넘길 것이 없습니다.'
      )
    ).toBeTruthy();
    expect(
      screen.queryByRole('region', { name: '현장에 넘길 배치' })
    ).toBeNull();
    expect(mockLoadBatch).not.toHaveBeenCalled();
  });
});
