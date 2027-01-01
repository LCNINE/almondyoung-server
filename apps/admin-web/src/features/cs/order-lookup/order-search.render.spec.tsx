/**
 * @jest-environment jsdom
 */
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import userEvent from '@testing-library/user-event';
import { discardCsDraftsOnSignout } from './cs-draft-owner';
import CsOrderLookup, { CsOrderSearch } from './index';
import { CsSearchStateProvider } from './search-state';
import { HeaderSearch } from '@/components/layout/header-search';
import { MobileNav } from '@/components/layout/mobile-nav';
import { guardedNavigate } from '@/lib/navigation-guard';
import * as permissionHooks from '@/hooks/use-permission';
import { orderActionClient } from './order-action-client';
import { pendingCancelStorageKey } from './cancel-recovery';
import { csOrderDateRange } from './cs-date-presets';
import { orderWorkViewClient } from '@/lib/api/domains/orders/order-work-view.client';
import * as readGateHooks from '@/features/main/read-gate';
import { CustomError } from '@/lib/api/customError';

const LINE_A = '11111111-1111-4111-8111-111111111111';
const LINE_B = '22222222-2222-4222-8222-222222222222';

function twoLineOrder(id = 'so-1') {
  return {
    id,
    displayOrderNo: '1001',
    status: 'confirmed',
    shippingAddress: {},
    lines: [
      { id: LINE_A, productName: '상품 A', quantity: 2 },
      { id: LINE_B, productName: '상품 B', quantity: 1 },
    ],
    fulfillmentOrder: null,
  };
}

function renderLineManagement() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
}

const mockGetSalesOrders = jest.fn<Promise<unknown>, unknown[]>();
const mockSearchSalesOrders = jest.fn();
const mockCsCaseCounts = jest.fn();
const mockGetSalesOrder = jest.fn<Promise<unknown>, unknown[]>();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockVariantsBatch = jest.fn<unknown, unknown[]>(() => ({
  data: new Map(),
}));
let mockSearchParams = '';
let mockUserId = 'user-a';

jest.mock('@/lib/api/domains', () => ({
  orders: {
    salesOrders: {
      getSalesOrders: (...args: unknown[]) => mockGetSalesOrders(...args),
      searchSalesOrders: (...args: unknown[]) => {
        mockSearchSalesOrders(...args);
        return mockGetSalesOrders(...args);
      },
      csCaseCounts: (...args: unknown[]) => mockCsCaseCounts(...args),
      getSalesOrder: (...args: unknown[]) => mockGetSalesOrder(...args),
    },
  },
}));
jest.mock('next/navigation', () => ({
  useSearchParams: () => new URLSearchParams(mockSearchParams),
  useRouter: () => ({ push: mockPush, replace: mockReplace }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: mockUserId } }),
  useMyPermissions: () => ({
    data: undefined,
    isPending: true,
    isError: false,
  }),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useUpdateSalesOrderMemo: () => ({ mutate: jest.fn(), isPending: false }),
}));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => children,
  Can: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/components/layout/menu-item-badges', () => ({
  MenuItemBadges: () => null,
}));
jest.mock('@/components/layout/order-step-remaining', () => ({
  StepDoneText: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));
jest.mock('./cs-fulfillment-work-panel', () => ({
  CsFulfillmentWorkPanel: () => <div aria-label="출고 작업 패널" />,
}));
jest.mock(
  '@/features/cs/return-exchange/components/request-return-dialog',
  () => ({
    RequestReturnDialog: ({ orderId }: { orderId: string }) => (
      <div role="dialog" aria-label="반품·교환 접수" data-order-id={orderId} />
    ),
  })
);
jest.mock('./read-only-contact-log', () => ({
  ReadOnlyContactLog: ({ salesOrderId }: { salesOrderId: string }) => (
    <div aria-label="읽기 전용 연락 기록" data-order-id={salesOrderId} />
  ),
}));
jest.mock('./cs-record-timeline', () => ({
  CsRecordTimeline: () => <div aria-label="이 주문의 기록" />,
}));
jest.mock('@/features/order/stall-board/cs/contact-log', () => ({
  ContactLog: ({
    draft,
    onDraft,
  }: {
    draft: { body: string };
    onDraft: (draft: unknown) => void;
  }) => (
    <input
      aria-label="테스트 연락 초안"
      value={draft.body}
      onChange={(event) => onDraft({ ...draft, body: event.target.value })}
    />
  ),
}));
jest.mock('@/features/order/stall-board/cs/memo-editor', () => ({
  MemoEditor: ({
    draft,
    onDraft,
  }: {
    draft: { text: string; base: string } | null;
    onDraft: (draft: unknown) => void;
  }) => (
    <input
      aria-label="테스트 메모 초안"
      value={draft?.text ?? ''}
      onChange={(event) => onDraft({ text: event.target.value, base: '' })}
    />
  ),
}));
jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: (...args: unknown[]) => mockVariantsBatch(...args),
}));
jest.mock('@/lib/services/medusa-customers/queries', () => ({
  useMedusaOrderById: () => ({ data: null }),
}));
jest.mock('./order-fulfillment-section', () => ({
  OrderFulfillmentSection: () => null,
}));
jest.mock('./order-action-readiness.client', () => ({
  orderActionReadinessKey: (id: string) => ['cs-order-readiness', id],
  readOrderActionReadiness: (id: string) =>
    Promise.resolve({
      salesOrderId: id,
      checkedAt: '2026-12-22T00:00:00.000Z',
      actions: {
        cancel: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        recipient: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        line_composition: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
        send_extra: {
          state: 'can_start',
          reasonCode: null,
          requiredPermissions: [],
        },
      },
      shipHold: [],
    }),
}));

function showSearch(management = false, withDefaultRetries = false) {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: withDefaultRetries ? 2 : false, retryDelay: 0 },
    },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderSearch management={management} />
    </QueryClientProvider>
  );
}

function showManagementWithSelectedOrder() {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    salesChannel: 'medusa',
    status: 'confirmed',
    orderDate: '2026-11-27T03:00:00.000Z',
    shippingAddress: {},
    lines: [],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsSearchStateProvider>
        <CsOrderSearch management />
        <CsOrderLookup management />
      </CsSearchStateProvider>
    </QueryClientProvider>
  );
}

describe('주문 상품의 옵션', () => {
  const SAME_NAME_ORDER = {
    ...twoLineOrder(),
    lines: [
      { id: LINE_A, productName: '브러시', quantity: 1, variantId: 'v-a' },
      { id: LINE_B, productName: '브러시', quantity: 1, variantId: 'v-b' },
    ],
  };
  let permission: jest.SpyInstance;

  let can: jest.SpyInstance;

  function allow(...keys: string[]) {
    can = jest.spyOn(permissionHooks, 'useCan').mockImplementation((anyOf) => ({
      status: 'ready',
      allowed: anyOf.some((key) => (keys as string[]).includes(key)),
    }));
    permission = jest.spyOn(permissionHooks, 'usePermissions').mockReturnValue({
      status: 'ready',
      roles: [],
      permissions: new Set([
        'order.order.edit',
        'order.order.cancel',
        'order.matching.write',
        ...keys,
      ]),
    } as ReturnType<typeof permissionHooks.usePermissions>);
  }

  beforeEach(() => {
    mockSearchParams = 'orderId=so-1';
    mockGetSalesOrder.mockResolvedValue(SAME_NAME_ORDER);
  });
  afterEach(() => {
    permission.mockRestore();
    can.mockRestore();
    mockVariantsBatch.mockReset();
    mockVariantsBatch.mockReturnValue({ data: new Map() });
  });

  it('상품 조회 권한이 없으면 단일상품이라고 하지 않고 필요한 권한을 알린다', async () => {
    allow();
    mockVariantsBatch.mockReturnValue({ data: undefined, isError: true });
    renderLineManagement();

    expect(
      await screen.findAllByRole('cell', { name: '옵션 확인 안 됨' })
    ).toHaveLength(2);
    expect(screen.queryByText('단일상품')).toBeNull();
    expect(screen.getByText(/필요한 권한: 상품 조회/)).not.toBeNull();
    expect(
      screen.queryByRole('button', { name: '옵션 다시 불러오기' })
    ).toBeNull();
  });

  it('읽는 중이면 확인 중이라고 하고 안내를 띄우지 않는다', async () => {
    allow('catalog.product.read');
    mockVariantsBatch.mockReturnValue({ data: undefined, isLoading: true });
    renderLineManagement();

    expect(
      await screen.findAllByRole('cell', { name: '옵션 확인 중' })
    ).toHaveLength(2);
    expect(screen.queryByText(/옵션을 확인하지 못한/)).toBeNull();
  });

  it('조회가 실패하면 그 자리에서 다시 불러온다', async () => {
    allow('catalog.product.read');
    const refetch = jest.fn();
    mockVariantsBatch.mockReturnValue({
      data: undefined,
      isError: true,
      refetch,
    });
    renderLineManagement();

    fireEvent.click(
      await screen.findByRole('button', { name: '옵션 다시 불러오기' })
    );
    expect(refetch).toHaveBeenCalledTimes(1);
  });

  it('응답에 없는 품목만 확인 안 됨이고, 옵션 없는 품목은 단일상품이다', async () => {
    allow('catalog.product.read');
    mockVariantsBatch.mockReturnValue({
      data: new Map([['v-a', { id: 'v-a', optionLabel: null }]]),
    });
    renderLineManagement();

    expect(
      await screen.findByRole('cell', { name: '단일상품' })
    ).not.toBeNull();
    expect(
      screen.getByRole('cell', { name: '옵션 확인 안 됨' })
    ).not.toBeNull();
    expect(screen.getByText(/옵션을 확인하지 못한/)).not.toBeNull();
    expect(mockVariantsBatch).toHaveBeenLastCalledWith(['v-a', 'v-b'], true);
  });

  it('이름이 같은 두 줄을 취소·바꾸기에서 옵션으로 구별한다', async () => {
    allow('catalog.product.read');
    mockVariantsBatch.mockReturnValue({
      data: new Map([
        ['v-a', { id: 'v-a', optionLabel: '빨강' }],
        ['v-b', { id: 'v-b', optionLabel: '파랑' }],
      ]),
    });
    renderLineManagement();
    await screen.findByRole('cell', { name: '빨강' });

    const redOptions = Array.from(document.querySelectorAll('select option'))
      .map((option) => option.textContent ?? '')
      .filter((text) => text.includes('브러시') && text.includes('빨강'));
    expect(redOptions).toHaveLength(2);
    expect(screen.queryByText(/옵션을 확인하지 못한/)).toBeNull();
  });
});

it('셀메이트로 나간 주문을 같은 화면의 다른 칸에서 준비중이라고 하지 않는다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  const batch = jest.spyOn(orderWorkViewClient, 'batch').mockResolvedValue([
    {
      salesOrderId: 'so-1',
      lines: [],
      boxes: [],
      csRecords: [],
      uploadedWaybills: [{ trackingNo: 'A' }],
    } as never,
  ]);
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    ...twoLineOrder(),
    shipmentPhase: 'preparing',
  });
  renderLineManagement();

  try {
    await screen.findByText(/^셀메이트로 나감 · 송장 1건/);
    expect(screen.queryByText('준비중')).toBeNull();
  } finally {
    batch.mockRestore();
    gate.mockRestore();
  }
});

it('상품 줄을 페이지 이동 없이 단일 선택하고 줄 메뉴에서 작업을 연다', async () => {
  const permission = jest
    .spyOn(permissionHooks, 'usePermissions')
    .mockReturnValue({
      status: 'ready',
      roles: [],
      permissions: new Set([
        'order.order.edit',
        'order.order.cancel',
        'order.matching.write',
      ]),
    });
  mockSearchParams = 'orderId=so-1';
  mockPush.mockClear();
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const view = renderLineManagement();

  try {
    const first = await screen.findByRole('radio', { name: /상품 A/ });
    const second = screen.getByRole('radio', { name: /상품 B/ });
    fireEvent.click(first);
    expect(first.getAttribute('aria-checked')).toBe('true');
    fireEvent.click(second);
    expect(first.getAttribute('aria-checked')).toBe('false');
    expect(second.getAttribute('aria-checked')).toBe('true');
    expect(mockPush).not.toHaveBeenCalled();

    const column = screen.getByRole('columnheader', { name: '줄 선택·작업' });
    expect(column.parentElement?.firstElementChild).toBe(column);
    await userEvent.click(
      screen.getByRole('button', { name: '상품 B 줄 메뉴' })
    );
    expect(screen.getByRole('menu').closest('table')).toBeNull();
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 취소' }));
    expect(screen.getByRole('heading', { name: /상품 B/ })).not.toBeNull();
    expect(
      screen.getByRole('combobox', { name: '상품' }).hasAttribute('disabled')
    ).toBe(true);

    const menu = screen.getByRole('button', { name: '상품 B 줄 메뉴' });
    fireEvent.click(screen.getByRole('button', { name: '작업 패널 닫기' }));
    expect(document.activeElement).toBe(menu);

    await userEvent.click(menu);
    fireEvent.click(
      screen.getByRole('menuitem', { name: '이 줄 상품 바꾸기' })
    );
    expect(
      screen
        .getByRole('combobox', { name: '바꿀 주문 상품 줄' })
        .hasAttribute('disabled')
    ).toBe(true);
  } finally {
    permission.mockRestore();
    view.unmount();
  }
});

it('URL 줄은 초기값이며 화면 선택은 URL을 바꾸지 않고 새로고침 때 초기값으로 돌아간다', async () => {
  mockSearchParams = `orderId=so-1&lineId=${LINE_B}`;
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const first = renderLineManagement();

  expect(
    (await screen.findByRole('radio', { name: /상품 B/ })).getAttribute(
      'aria-checked'
    )
  ).toBe('true');
  fireEvent.click(screen.getByRole('radio', { name: /상품 A/ }));
  expect(
    screen.getByRole('radio', { name: /상품 A/ }).getAttribute('aria-checked')
  ).toBe('true');
  expect(mockPush).not.toHaveBeenCalled();
  first.unmount();

  const reloaded = renderLineManagement();
  try {
    expect(
      (await screen.findByRole('radio', { name: /상품 B/ })).getAttribute(
        'aria-checked'
      )
    ).toBe('true');
  } finally {
    reloaded.unmount();
  }
});

it('다른 줄을 고르면 미저장 초안을 앱 안에서 확인하고 유지·Esc가 기존 줄을 지킨다', async () => {
  const scrollDescriptor = Object.getOwnPropertyDescriptor(
    Element.prototype,
    'scrollIntoView'
  );
  Object.defineProperty(Element.prototype, 'scrollIntoView', {
    configurable: true,
    writable: true,
    value: jest.fn(),
  });
  const permission = jest
    .spyOn(permissionHooks, 'usePermissions')
    .mockReturnValue({
      status: 'ready',
      roles: [],
      permissions: new Set(['order.order.edit', 'order.order.cancel']),
    });
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const view = renderLineManagement();

  try {
    fireEvent.click(await screen.findByRole('radio', { name: /상품 A/ }));
    await userEvent.click(
      screen.getByRole('button', { name: '상품 A 줄 메뉴' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 취소' }));
    fireEvent.change(screen.getByRole('spinbutton', { name: '수량' }), {
      target: { value: '2' },
    });
    fireEvent.click(screen.getByRole('radio', { name: /상품 B/ }));

    expect(screen.getByRole('alertdialog')).not.toBeNull();
    expect(document.activeElement).toBe(
      screen.getByRole('button', { name: '기존 줄 유지' })
    );
    fireEvent.keyDown(screen.getByRole('alertdialog'), { key: 'Escape' });
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('radio', { name: /상품 B/ })
      )
    );
    expect(
      screen.getByRole('radio', { name: /상품 A/ }).getAttribute('aria-checked')
    ).toBe('true');
    expect(
      (screen.getByRole('spinbutton', { name: '수량' }) as HTMLInputElement)
        .value
    ).toBe('2');

    fireEvent.click(screen.getByRole('radio', { name: /상품 B/ }));
    fireEvent.click(
      screen.getByRole('button', { name: '작성 내용 버리고 바꾸기' })
    );
    expect(
      screen.getByRole('radio', { name: /상품 B/ }).getAttribute('aria-checked')
    ).toBe('true');
    expect(
      (screen.getByRole('spinbutton', { name: '수량' }) as HTMLInputElement)
        .value
    ).toBe('1');
  } finally {
    if (scrollDescriptor)
      Object.defineProperty(
        Element.prototype,
        'scrollIntoView',
        scrollDescriptor
      );
    else Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
    permission.mockRestore();
    view.unmount();
  }
});

it('결과 확인이 필요한 작업은 다른 줄 전환을 막고 누른 줄에 이유를 보인다', async () => {
  mockSearchParams = `orderId=so-1&lineId=${LINE_A}`;
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  window.sessionStorage.setItem(pendingCancelStorageKey('so-1'), 'invalid');
  const view = renderLineManagement();

  try {
    await screen.findByRole('radio', { name: /상품 A/ });
    await screen.findByText('취소 결과 확인 필요');
    fireEvent.click(screen.getByRole('radio', { name: /상품 B/ }));
    expect(
      screen.getByRole('radio', { name: /상품 A/ }).getAttribute('aria-checked')
    ).toBe('true');
    expect(screen.getByText(/같은 작업 결과를 확인한 뒤/)).not.toBeNull();
    expect(
      screen.getByText(/같은 작업 결과를 확인한 뒤/).closest('td')?.colSpan
    ).toBe(6);
  } finally {
    view.unmount();
    window.sessionStorage.removeItem(pendingCancelStorageKey('so-1'));
  }
});

it('이 줄 기록은 줄 기록과 주문 전체 기록을 구분하고 실패하면 다시 읽는다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const batch = jest.spyOn(orderWorkViewClient, 'batch').mockResolvedValue([
    {
      salesOrderId: 'so-1',
      fulfillmentOrderId: null,
      warehouseId: null,
      warehouseName: null,
      lines: [],
      boxes: [],
      csRecords: [
        {
          key: 'line',
          type: 'consult',
          done: true,
          salesOrderLineId: LINE_A,
          shipmentIds: null,
          at: '2026-12-21T00:00:00Z',
          actorId: null,
        },
        {
          key: 'whole',
          type: 'address',
          done: true,
          salesOrderLineId: null,
          shipmentIds: null,
          at: '2026-12-21T01:00:00Z',
          actorId: null,
        },
      ],
    },
  ]);
  const view = renderLineManagement();

  try {
    await userEvent.click(
      await screen.findByRole('button', { name: '상품 A 줄 메뉴' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 기록' }));
    expect((await screen.findAllByText(/일반상담/)).length).toBeGreaterThan(0);
    expect(screen.getByText(/주문 전체.*배송지수정/)).not.toBeNull();
  } finally {
    view.unmount();
    batch.mockRestore();
    gate.mockRestore();
  }
});

it('이 줄 기록 조회 실패는 그 자리에서 다시 시도한다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const batch = jest
    .spyOn(orderWorkViewClient, 'batch')
    .mockRejectedValueOnce(new Error('network'))
    .mockResolvedValueOnce([
      {
        salesOrderId: 'so-1',
        fulfillmentOrderId: null,
        warehouseId: null,
        warehouseName: null,
        lines: [],
        boxes: [],
        csRecords: [],
      },
    ]);
  const view = renderLineManagement();

  try {
    await userEvent.click(
      await screen.findByRole('button', { name: '상품 A 줄 메뉴' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 기록' }));
    fireEvent.click(await screen.findByRole('button', { name: '다시 시도' }));
    await screen.findByText('이 줄의 기록이 없습니다.');
    expect(batch).toHaveBeenCalledTimes(2);
  } finally {
    view.unmount();
    batch.mockRestore();
    gate.mockRestore();
  }
});

it('주문 조회 권한이 없으면 줄 기록 요청을 보내지 않고 이유를 보인다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: false,
    pending: false,
    failed: false,
    hiddenReason: '주문 조회 권한이 있어야 보입니다',
  });
  const batch = jest.spyOn(orderWorkViewClient, 'batch');
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const view = renderLineManagement();

  try {
    const opener = await screen.findByRole('button', {
      name: '상품 A 줄 메뉴',
    });
    batch.mockClear();
    await userEvent.click(opener);
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 기록' }));
    expect(
      within(screen.getByRole('region', { name: '이 줄 기록' })).getByText(
        '권한 필요: 주문 조회'
      )
    ).not.toBeNull();
    expect(batch).not.toHaveBeenCalled();
  } finally {
    view.unmount();
    batch.mockRestore();
    gate.mockRestore();
  }
});

it('줄 메뉴는 Esc와 바깥 클릭으로 닫히고 Esc는 ⋯로 포커스를 돌린다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const view = renderLineManagement();

  try {
    const opener = await screen.findByRole('button', {
      name: '상품 A 줄 메뉴',
    });
    await userEvent.click(opener);
    fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
    expect(screen.queryByRole('menu')).toBeNull();
    await waitFor(() => expect(document.activeElement).toBe(opener));

    await userEvent.click(opener);
    fireEvent.pointerDown(document.body);
    expect(screen.queryByRole('menu')).toBeNull();
  } finally {
    view.unmount();
  }
});

it('같은 이름 두 줄은 줄 번호로 구분한다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    ...twoLineOrder(),
    lines: [
      { id: LINE_A, productName: '같은 상품', quantity: 2 },
      { id: LINE_B, productName: '같은 상품', quantity: 1 },
    ],
  });
  const view = renderLineManagement();

  try {
    const second = await screen.findByRole('radio', {
      name: '같은 상품 (2번째 줄)',
    });
    fireEvent.click(second);
    expect(
      screen.getByRole('button', { name: '같은 상품 (2번째 줄) 줄 메뉴' })
    ).not.toBeNull();
  } finally {
    view.unmount();
  }
});

it('결과 확인 중에도 이 줄 기록은 선택을 바꾸지 않고 읽는다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  const batch = jest.spyOn(orderWorkViewClient, 'batch').mockResolvedValue([
    {
      salesOrderId: 'so-1',
      fulfillmentOrderId: null,
      warehouseId: null,
      warehouseName: null,
      lines: [],
      boxes: [],
      csRecords: [],
    },
  ]);
  mockSearchParams = `orderId=so-1&lineId=${LINE_A}`;
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  window.sessionStorage.setItem(pendingCancelStorageKey('so-1'), 'invalid');
  const view = renderLineManagement();

  try {
    await screen.findByText('취소 결과 확인 필요');
    await userEvent.click(
      screen.getByRole('button', { name: '상품 B 줄 메뉴' })
    );
    fireEvent.click(screen.getByRole('menuitem', { name: '이 줄 기록' }));
    expect(await screen.findByText('상품 B 기록')).not.toBeNull();
    expect(
      screen.getByRole('radio', { name: /상품 A/ }).getAttribute('aria-checked')
    ).toBe('true');
  } finally {
    view.unmount();
    window.sessionStorage.removeItem(pendingCancelStorageKey('so-1'));
    batch.mockRestore();
    gate.mockRestore();
  }
});

it('취소 링크에 줄 번호가 없으면 고를 줄을 안내한다', async () => {
  mockSearchParams = 'orderId=so-1&action=cancel_line';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const view = renderLineManagement();

  try {
    expect(await screen.findByText('취소할 상품 줄을 고르세요')).not.toBeNull();
  } finally {
    view.unmount();
  }
});

it('세 주문을 전환하면 이전 주문의 체크가 남지 않는다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(async (id: unknown) =>
    twoLineOrder(String(id))
  );
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  const view = render(tree());

  try {
    fireEvent.click(await screen.findByRole('radio', { name: /상품 B/ }));
    expect(
      (screen.getByRole('radio', { name: /상품 B/ }) as HTMLInputElement)
        .checked
    ).toBe(true);

    for (const id of ['so-2', 'so-3']) {
      mockSearchParams = `orderId=${id}`;
      view.rerender(tree());
      await waitFor(() => expect(mockGetSalesOrder).toHaveBeenCalledWith(id));
      await waitFor(() =>
        expect(
          screen
            .getByRole('radio', { name: /상품 B/ })
            .getAttribute('aria-checked')
        ).toBe('false')
      );
    }
  } finally {
    view.unmount();
  }
});

it('작업은 한 자리만 보이고 숨긴 폼의 초안은 되돌아와도 남는다', async () => {
  const permission = jest
    .spyOn(permissionHooks, 'usePermissions')
    .mockReturnValue({
      status: 'ready',
      roles: [],
      permissions: new Set([
        'order.order.edit',
        'order.order.cancel',
        'fulfillment.shipment.override_recipient',
        'order.matching.write',
        'order.claim.write',
      ]),
    });
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    status: 'confirmed',
    shippingAddress: {},
    lines: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        productName: '시험 상품',
        quantity: 2,
      },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  try {
    const cancelButton = await screen.findByRole('button', {
      name: '상품 취소하기',
    });
    await waitFor(() =>
      expect((cancelButton as HTMLButtonElement).disabled).toBe(false)
    );
    fireEvent.click(cancelButton);
    const cancel = document.getElementById('cs-cancel-line');
    const recipient = document.getElementById('cs-recipient-line');
    if (!cancel) throw new Error('상품 취소 패널이 없습니다.');

    expect(cancel?.parentElement?.hidden).toBe(false);
    expect(recipient?.parentElement?.hidden).toBe(true);
    expect(document.getElementById('cs-open-work-panel')?.className).toContain(
      'scroll-mt-[4.5rem]'
    );
    expect(
      screen.queryByRole('button', { name: '수령인 정보 적용' })
    ).toBeNull();

    const quantity = within(cancel).getByRole('spinbutton', {
      name: '수량',
    }) as HTMLInputElement;
    fireEvent.change(quantity, { target: { value: '2' } });
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);
    const go = jest.fn();
    guardedNavigate(go);
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(go).not.toHaveBeenCalled();
    confirm.mockRestore();

    fireEvent.click(
      screen.getByRole('button', { name: '받는 분·주소 바꾸기' })
    );

    expect(cancel?.parentElement?.hidden).toBe(true);
    expect(recipient?.parentElement?.hidden).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '상품 취소하기' }));
    expect(quantity.value).toBe('2');
    expect(screen.getByRole('spinbutton', { name: '수량' })).toBe(quantity);

    const opener = screen.getByRole('button', { name: '상품 취소하기' });
    fireEvent.click(screen.getByRole('button', { name: '작업 패널 닫기' }));
    expect(document.activeElement).toBe(opener);
  } finally {
    permission.mockRestore();
    view.unmount();
  }
});

it('주문내역 취소 링크는 한 자리 패널을 열고, 일반 CS 조회에는 작업 패널이 없다', async () => {
  mockSearchParams =
    'orderId=so-1&lineId=11111111-1111-4111-8111-111111111111&action=cancel_line';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    status: 'confirmed',
    shippingAddress: {},
    lines: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        productName: '시험 상품',
        quantity: 1,
      },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const management = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(
      document.getElementById('cs-cancel-line')?.parentElement?.hidden
    ).toBe(false);
  });
  management.unmount();

  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );
  expect(screen.queryByRole('region', { name: '할 수 있는 일' })).toBeNull();
  expect(document.getElementById('cs-open-work-panel')).toBeNull();
});

it('숨긴 패널은 조회 명령을 자동 실행하지 않고 결과 확인 표시는 주문별로 바뀐다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation((id) =>
    Promise.resolve({
      id,
      displayOrderNo: String(id),
      status: 'confirmed',
      shippingAddress: {},
      lines: [],
      fulfillmentOrder: null,
    })
  );
  window.sessionStorage.setItem(pendingCancelStorageKey('so-1'), 'invalid');
  const preview = jest.spyOn(orderActionClient, 'preview');
  const outcome = jest.spyOn(orderActionClient, 'outcome');
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const show = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  const view = render(show());

  try {
    expect(await screen.findByText('취소 결과 확인 필요')).toBeTruthy();
    expect(preview).not.toHaveBeenCalled();
    expect(outcome).not.toHaveBeenCalled();

    mockSearchParams = 'orderId=so-2';
    view.rerender(show());
    await screen.findAllByText('so-2');

    expect(screen.queryByText('취소 결과 확인 필요')).toBeNull();
  } finally {
    preview.mockRestore();
    outcome.mockRestore();
    window.sessionStorage.removeItem(pendingCancelStorageKey('so-1'));
    view.unmount();
  }
});

beforeAll(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => '33333333-3333-4333-8333-333333333333',
  });
});

beforeEach(() => {
  mockSearchParams = '';
  mockUserId = 'user-a';
  mockPush.mockReset();
  mockReplace.mockReset();
  mockGetSalesOrders.mockReset();
  mockSearchSalesOrders.mockReset();
  mockCsCaseCounts.mockReset();
  mockCsCaseCounts.mockResolvedValue({ counts: {} });
  mockGetSalesOrder.mockReset();
  mockGetSalesOrders.mockResolvedValue({
    data: [
      {
        id: 'so-1',
        displayOrderNo: '1001',
        channelOrderId: 'order_123',
        salesChannel: 'medusa',
        customerName: '주문자',
        customerPhone: '010-0000-1234',
        orderDate: '2026-11-27T03:00:00.000Z',
        status: 'confirmed',
        lines: [{ id: 'line-1', productName: '대표 상품', quantity: 2 }],
        shippingAddress: {
          recipientName: '받는분',
          phone: '010-1111-2222',
        },
      },
    ],
    total: 1,
    page: 1,
    limit: 20,
    totalPages: 1,
  });
});

it.each([
  ['주문번호', 'orderNo', '20261127-1001'],
  ['받는 분', 'receiver', '받는분'],
  ['연락처', 'phone', '2222'],
])('%s로 찾고 CS 상세로 연다', async (label, type, keyword) => {
  showSearch();

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: type },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: keyword },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      keyword,
      keywordType: type,
      limit: 20,
      offset: 0,
    });
  });

  const link = await screen.findByRole('link', { name: /20261127-1001/ });
  expect(link.getAttribute('href')).toBe(
    '/cs?orderId=so-1&orderNo=20261127-1001'
  );
  expect(link.textContent).toContain('자사몰');
});

it('CS 기본 조건을 실제 요청에 보내고 결과 위 칩을 지우면 바로 다시 찾는다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'receiver' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '받는분' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() =>
    expect(mockSearchSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({ unshippedOnly: true, missingWaybillOnly: true })
    )
  );
  expect(mockSearchSalesOrders.mock.calls.at(-1)?.[0]).not.toHaveProperty(
    'csExactOrderNoFirst'
  );

  fireEvent.click(screen.getByRole('button', { name: '미발송 조건 해제' }));

  await waitFor(() =>
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ missingWaybillOnly: true })
    )
  );
  expect(mockSearchSalesOrders.mock.calls.at(-1)?.[0]).not.toHaveProperty(
    'unshippedOnly'
  );
});

it('최근 7일도 보내며 지운 기본 칩은 다음 검색에서 되살리지 않고 칩은 마지막 요청을 따른다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'receiver' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '받는분' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  const week = csOrderDateRange('week');
  await waitFor(() =>
    expect(mockSearchSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        startDate: week.startDate,
        endDate: week.endDate,
      })
    )
  );

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '다른분' },
  });
  expect(
    screen.getByRole('button', { name: '받는 분: 받는분 조건 해제' })
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: '받는 분: 다른분 조건 해제' })
  ).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '미발송 조건 해제' }));
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(3));
  expect(mockSearchSalesOrders.mock.calls.at(-1)?.[0]).not.toHaveProperty(
    'unshippedOnly'
  );
});

it('현재 송장번호 검색은 기본 조건 없이 찾고, 기본 조건으로 0건이면 한 번에 풀어 다시 찾는다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    limit: 20,
    totalPages: 0,
  });
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'trackingNo' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '1234567890' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'unshippedOnly'
  );
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'missingWaybillOnly'
  );
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'startDate'
  );

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'receiver' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '받는분' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  fireEvent.click(
    await screen.findByRole('button', { name: '기본 조건 빼고 다시 찾기' })
  );

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(3));
  expect(mockSearchSalesOrders.mock.calls[2][0]).not.toHaveProperty(
    'unshippedOnly'
  );
  expect(mockSearchSalesOrders.mock.calls[2][0]).not.toHaveProperty(
    'missingWaybillOnly'
  );
  expect(mockSearchSalesOrders.mock.calls[2][0]).not.toHaveProperty(
    'startDate'
  );
});

it.each([
  ['all', '202612281234'],
  ['all', '#3900'],
  ['orderNo', '202612281234'],
  ['orderNo', '3900'],
] as const)(
  '정확한 %s 주문번호 %s는 기본 조건 없이 먼저 찾는다',
  async (type, keyword) => {
    showSearch(true);

    fireEvent.change(screen.getByLabelText('찾을 기준'), {
      target: { value: type },
    });
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: keyword },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
    expect(mockSearchSalesOrders.mock.calls[0][0]).toEqual(
      expect.objectContaining({ csExactOrderNoFirst: true })
    );
    expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
      'unshippedOnly'
    );
    expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
      'missingWaybillOnly'
    );
    expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
      'startDate'
    );
  }
);

it('일반 통합검색에는 정확한 번호 정렬을 요청하지 않는다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'all' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '받는분' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'csExactOrderNoFirst'
  );
});

it.each(['orderNo', 'trackingNo'] as const)(
  '%s 기준이어도 검색어가 비면 최근 7일 기본 조건으로만 조회한다',
  async (type) => {
    showSearch(true);

    fireEvent.change(screen.getByLabelText('찾을 기준'), {
      target: { value: type },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
    expect(mockSearchSalesOrders.mock.calls[0][0]).toEqual(
      expect.objectContaining({
        ...csOrderDateRange('week'),
        unshippedOnly: true,
        missingWaybillOnly: true,
      })
    );
  }
);

it('접힌 상세 조건에 오류가 있으면 펼쳐서 해당 칸을 보여 준다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByText('조건 더보기'));
  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2026-12-20' },
  });
  fireEvent.click(screen.getByText('조건 더보기'));
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(
    screen
      .getByRole('button', { name: '조건 더보기' })
      .getAttribute('aria-expanded')
  ).toBe('true');
  expect(screen.getByRole('alert').textContent).toContain('주문일 끝');
  expect(document.activeElement).toBe(
    screen.getByLabelText('주문일 끝 (선택)')
  );
});

it('기간 칩을 지워 2글자 검색 제한을 넘을 수 없다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '가나' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('button', { name: '최근 7일 조건 해제' }));

  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert').textContent).toContain('2글자');
});

it('기간과 검색어가 없으면 출고 조건만 남겨 조회하지 않는다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByRole('button', { name: '최근 7일 조건 해제' }));

  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);
  expect(screen.getByRole('alert').textContent).toContain('주문일');
});

it.each(['1234', '01012345678'])(
  '통합검색 숫자 %s는 기본 조건을 유지한다',
  async (keyword) => {
    showSearch(true);

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: keyword },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
    expect(mockSearchSalesOrders.mock.calls[0][0]).toEqual(
      expect.objectContaining({ unshippedOnly: true, missingWaybillOnly: true })
    );
  }
);

it('주문번호 기준의 짧은 숫자는 기본 조건을 유지한다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'orderNo' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '12' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  expect(mockSearchSalesOrders.mock.calls[0][0]).toEqual(
    expect.objectContaining({ unshippedOnly: true, missingWaybillOnly: true })
  );
});

it('날짜만으로 0건이면 기본 조건 해제 대신 최근 30일로 넓힌다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [],
    total: 0,
    page: 1,
    limit: 20,
    totalPages: 0,
  });
  showSearch(true);

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  fireEvent.click(
    await screen.findByRole('button', { name: '최근 30일로 다시 찾기' })
  );

  const month = csOrderDateRange('month');
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2));
  expect(mockSearchSalesOrders.mock.calls[1][0]).toEqual(
    expect.objectContaining({
      startDate: month.startDate,
      endDate: month.endDate,
      unshippedOnly: true,
      missingWaybillOnly: true,
    })
  );

  // 넓혀도 0건이면 그때 남은 조건을 풀고, 넓힌 기간은 그대로 둔다.
  fireEvent.click(
    await screen.findByRole('button', { name: '기본 조건 빼고 다시 찾기' })
  );
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(3));
  const relaxed = mockSearchSalesOrders.mock.calls[2][0];
  expect(relaxed).toEqual(
    expect.objectContaining({
      startDate: month.startDate,
      endDate: month.endDate,
    })
  );
  expect(relaxed.unshippedOnly).not.toBe(true);
  expect(relaxed.missingWaybillOnly).not.toBe(true);
});

it('주문일 한쪽만 적용해도 걸린 조건에 보이고 해제할 수 있다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '받는분' },
  });
  fireEvent.click(screen.getByText('조건 더보기'));
  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2026-12-01' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  fireEvent.click(
    screen.getByRole('button', { name: '주문일: 2026-12-01부터 조건 해제' })
  );

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2));
  expect(mockSearchSalesOrders.mock.calls[1][0]).not.toHaveProperty(
    'startDate'
  );
});

it('기간 없이 2글자로 찾으면 같은 안내를 한 번만 보여 준다', () => {
  showSearch(true);

  fireEvent.click(screen.getByRole('button', { name: /최근 7일/ }));
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '가나' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(mockSearchSalesOrders).not.toHaveBeenCalled();
  expect(screen.getAllByText(/2글자는/)).toHaveLength(1);
});

it('접힌 추가 검색어 조건이 칩 해제를 막으면 걸린 조건 바로 아래에 이유를 보여 준다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByText('조건 더보기'));
  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '가나' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));

  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.click(screen.getByText('조건 더보기'));
  fireEvent.click(screen.getByRole('button', { name: '최근 7일 조건 해제' }));

  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);
  const chips = screen.getByLabelText('걸린 조건');
  expect(chips.nextElementSibling?.getAttribute('role')).toBe('alert');
  expect(chips.nextElementSibling?.textContent).toContain('2글자');
});

it('CS 자세히 찾기는 지원하는 보조 기준만 보이고 두 검색어를 본문으로 보낸다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByText('자세히 찾기'));
  const secondaryType = screen.getByLabelText(
    '추가 검색 기준'
  ) as HTMLSelectElement;

  expect(
    Array.from(secondaryType.options).map((option) => option.textContent)
  ).toEqual(['주문번호', '상품명', '현재 송장번호']);
  expect(screen.queryByText('금액')).toBeNull();

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '1001' },
  });
  fireEvent.change(secondaryType, { target: { value: 'product' } });
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '대표 상품' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: '1001',
        keywordType: 'all',
        secondaryKeyword: '대표 상품',
        secondaryKeywordType: 'product',
        limit: 20,
        offset: 0,
      })
    );
  });

  expect(window.location.search).not.toContain('대표');
});

it('기본 검색어 없이 보조만 찾고, 빈 보조는 기존 검색을 유지한다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: undefined,
        keywordType: undefined,
        secondaryKeyword: '1001',
        secondaryKeywordType: 'orderNo',
      })
    );
  });

  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.not.objectContaining({ secondaryKeyword: expect.anything() })
    );
  });
});

it('자세히 찾기를 끄면 입력했던 보조 검색어를 요청에서 제외한다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '1001' },
  });
  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  expect(screen.queryByLabelText('추가 검색어')).toBeNull();

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '대표 상품' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1));
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'secondaryKeyword'
  );
  expect(mockSearchSalesOrders.mock.calls[0][0]).not.toHaveProperty(
    'secondaryKeywordType'
  );
});

it('짧은 보조 검색어는 제출하지 않고 추가 입력에 초점을 돌린다', () => {
  showSearch(true);

  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '1' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(screen.getByRole('alert').textContent).toContain('추가 검색어 1글자');
  expect(document.activeElement).toBe(
    screen.getByRole('textbox', { name: '추가 검색어' })
  );
  expect(mockSearchSalesOrders).not.toHaveBeenCalled();
});

it('긴 보조 검색어를 더해도 기본 1글자 광범위 검색을 허용하지 않는다', () => {
  showSearch(true);

  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('검색어'), { target: { value: '1' } });
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '대표 상품' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(screen.getByRole('alert').textContent).toContain(
    '1글자는 검색할 수 없습니다'
  );
  expect(document.activeElement).toBe(screen.getByLabelText('검색어'));
  expect(mockSearchSalesOrders).not.toHaveBeenCalled();
});

it('CS 관리에서는 과거 주문번호를 기간 제한 없이 찾는다', async () => {
  showSearch(true);

  expect(
    (screen.getByLabelText('주문일 시작 (선택)') as HTMLInputElement).value
  ).toBe('');
  expect(
    (screen.getByLabelText('주문일 끝 (선택)') as HTMLInputElement).value
  ).toBe('');

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      keyword: '20261127-1001',
      keywordType: 'all',
      csExactOrderNoFirst: true,
      include: 'work',
      limit: 20,
      offset: 0,
    });
  });
  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);

  const link = await screen.findByRole('link', { name: /20261127-1001/ });
  expect(link.getAttribute('href')).toBe(
    '/cs/management?orderId=so-1&orderNo=20261127-1001'
  );

  const results = screen.getByRole('list', { name: 'CS 주문 검색 결과' });
  const items = within(results).getAllByRole('listitem');
  expect(items).toHaveLength(1);
  expect(items[0].textContent).toContain('확정');
  expect(items[0].textContent).toContain('대표 상품');
  expect(items[0].textContent).toContain('1줄 / 2개');
  expect(items[0].textContent).toContain('받는분');
  expect(items[0].textContent).toContain('010-1111-2222');
  expect(items[0].textContent).toContain('자사몰');
});

it('상자 부가 조회가 실패해도 기본 주문 결과를 다시 읽고 실패를 알린다', async () => {
  mockGetSalesOrders.mockRejectedValueOnce(
    new CustomError({ message: 'work unavailable', statusCode: 500 })
  );
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  const results = await screen.findByRole('list', {
    name: 'CS 주문 검색 결과',
  });
  expect(within(results).getByRole('link', { name: /1001/ })).toBeTruthy();
  expect(within(results).getByText(/출고 정보를 읽지 못했어요/)).toBeTruthy();
  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2);
  expect(mockSearchSalesOrders.mock.calls[0][0]).toEqual(
    expect.objectContaining({ include: 'work' })
  );
  expect(mockSearchSalesOrders.mock.calls[1][0]).toEqual(
    expect.objectContaining({ include: undefined })
  );
});

it('주문 검색이 권한 거절이면 기본 주문을 다시 요청하지 않는다', async () => {
  mockGetSalesOrders.mockRejectedValue(
    new CustomError({ message: 'Forbidden', statusCode: 403 })
  );
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '주문을 찾지 못했어요.'
  );
  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);
});

it('통합검색이 이름·연락처를 찾지 않았으면 결과가 없을 때 그렇게 알린다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [],
    total: 0,
    keywordScope: 'order-product',
  });
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '가상 수령인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText(
    '받는 분·연락처로는 찾지 않았어요. 개인정보 보기 권한이 필요해요.'
  );
  expect(screen.queryByText(/주문번호·상품명만 찾습니다/)).toBeNull();
});

it('통합검색이 이름·연락처를 찾지 않았으면 결과가 있어도 범위를 알린다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [
      {
        id: 'so-1',
        displayOrderNo: '1001',
        channelOrderId: 'order_123',
        salesChannel: 'medusa',
        status: 'pending',
        orderDate: '2026-11-27T01:00:00.000Z',
        lines: [],
      },
    ],
    total: 1,
    keywordScope: 'order-product',
  });
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText('이 계정의 통합검색은 주문번호·상품명만 찾습니다.');
  expect(screen.queryByText(/개인정보 보기 권한이 필요해요/)).toBeNull();
});

it('이름·연락처까지 찾았으면 검색 범위 안내를 붙이지 않는다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [],
    total: 0,
    keywordScope: 'full',
  });
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '가상 수령인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText(/맞는 주문이 없어요/);
  expect(screen.queryByText(/주문번호·상품명만 찾습니다/)).toBeNull();
  expect(screen.queryByText(/개인정보 보기 권한/)).toBeNull();
});

it.each([
  ['receiver', '가상 수령인'],
  ['phone', '01000000000'],
])(
  '%s 검색이 권한 거절이면 필요한 권한을 알리고 다시 시도를 권하지 않는다',
  async (type, value) => {
    mockGetSalesOrders.mockRejectedValue(
      new CustomError({ message: 'Forbidden', statusCode: 403 })
    );
    showSearch(true, true);

    fireEvent.change(screen.getByLabelText('찾을 기준'), {
      target: { value: type },
    });
    fireEvent.change(screen.getByLabelText('검색어'), { target: { value } });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    expect((await screen.findByRole('alert')).textContent).toBe(
      '받는 분·연락처로 찾으려면 개인정보 보기 권한이 필요해요. 주문번호나 상품명으로 찾아 주세요.'
    );
    expect(screen.queryByRole('button', { name: '다시 시도' })).toBeNull();
  }
);

it('받는 분 검색이 권한이 아닌 이유로 실패하면 다시 시도할 수 있다', async () => {
  mockGetSalesOrders.mockRejectedValue(
    new CustomError({ message: 'Unavailable', statusCode: 503 })
  );
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'receiver' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '가상 수령인' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText('주문을 찾지 못했어요.');
  screen.getByRole('button', { name: '다시 시도' });
});

it('관리 검색의 부가 조회와 기본 조회가 모두 실패하면 두 번만 요청한다', async () => {
  mockGetSalesOrders.mockRejectedValue(
    new CustomError({ message: 'Unavailable', statusCode: 500 })
  );
  showSearch(true, true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect((await screen.findByRole('alert')).textContent).toContain(
    '주문을 찾지 못했어요.'
  );
  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2);
});

it('CS 건수 조회가 실패해도 주문 결과는 남고 건수를 못 읽었다고 알린다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  mockCsCaseCounts.mockRejectedValueOnce(new Error('case count unavailable'));

  try {
    showSearch(true);
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '20261127-1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const results = await screen.findByRole('list', {
      name: 'CS 주문 검색 결과',
    });
    expect(within(results).getByRole('link', { name: /1001/ })).toBeTruthy();
    expect(
      await within(results).findByText('CS 건수를 읽지 못했어요.')
    ).toBeTruthy();
    expect(mockCsCaseCounts).toHaveBeenCalledTimes(1);
    expect(mockCsCaseCounts).toHaveBeenCalledWith(['so-1']);
  } finally {
    gate.mockRestore();
  }
});

it('CS 건수 조회에서 서버 권한 거절을 받으면 필요한 권한을 알려 준다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: true,
    pending: false,
    failed: false,
    hiddenReason: null,
  });
  mockCsCaseCounts.mockRejectedValue(
    new CustomError({ message: 'Forbidden', statusCode: 403 })
  );

  try {
    showSearch(true, true);
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '20261127-1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const results = await screen.findByRole('list', {
      name: 'CS 주문 검색 결과',
    });
    expect(
      await within(results).findByText(/필요한 권한: CS 문의 조회/)
    ).toBeTruthy();
    expect(within(results).queryByText('CS 건수를 읽지 못했어요.')).toBeNull();
    expect(mockCsCaseCounts).toHaveBeenCalledTimes(1);
  } finally {
    gate.mockRestore();
  }
});

it('CS 문의 조회 권한이 없으면 건수 요청을 보내지 않고 필요한 권한을 보여 준다', async () => {
  const gate = jest.spyOn(readGateHooks, 'useReadGate').mockReturnValue({
    enabled: false,
    pending: false,
    failed: false,
    hiddenReason: 'CS 문의 조회 권한이 있어야 보입니다',
  });

  try {
    showSearch(true);
    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '20261127-1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const results = await screen.findByRole('list', {
      name: 'CS 주문 검색 결과',
    });
    expect(within(results).getByText(/필요한 권한: CS 문의 조회/)).toBeTruthy();
    expect(mockCsCaseCounts).not.toHaveBeenCalled();
  } finally {
    gate.mockRestore();
  }
});

it('판매주문 상태를 날짜·검색어와 함께 서버에 전달하고 검색 전에는 요청하지 않는다', async () => {
  showSearch(true);

  expect(screen.getByText(/기본 조건은 결과 위에서/)).toBeTruthy();

  const status = screen.getByLabelText('판매주문 상태') as HTMLSelectElement;
  expect(
    Array.from(status.options).map((option) => option.textContent)
  ).toEqual(['전체 상태', '접수', '확정', '외부 출고', '취소']);

  fireEvent.change(status, { target: { value: 'confirmed' } });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '일주일' }));
  expect(mockSearchSalesOrders).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  const range = csOrderDateRange('week');
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({
        keyword: '20261127-1001',
        keywordType: 'all',
        status: 'confirmed',
        startDate: range.startDate,
        endDate: range.endDate,
        limit: 20,
        offset: 0,
      })
    );
  });
  expect(window.location.search).not.toContain('confirmed');

  fireEvent.change(screen.getByLabelText('표시 건수'), {
    target: { value: '30' },
  });
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'confirmed', limit: 30, offset: 0 })
    );
  });

  fireEvent.change(status, { target: { value: '' } });
  expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2);
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenCalledTimes(3);
  });
  expect(mockSearchSalesOrders.mock.calls[2][0]).not.toHaveProperty('status');
});

it('판매주문 상태만 고르면 31일 날짜 제한을 유지한다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('판매주문 상태'), {
    target: { value: 'shipped' },
  });
  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2026-01-01' },
  });
  fireEvent.change(screen.getByLabelText('주문일 끝 (선택)'), {
    target: { value: '2026-03-01' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(screen.getByRole('alert').textContent).toContain('31일 이내');
  expect(mockSearchSalesOrders).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '일주일' }));
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'shipped', keyword: undefined })
    );
  });
});

it('결과의 줄 수는 같은 상품과 취소된 줄도 포함한 저장 라인 수다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [
      {
        id: 'so-1',
        displayOrderNo: '1001',
        channelOrderId: 'order_123',
        salesChannel: 'medusa',
        status: 'confirmed',
        orderDate: '2026-11-27T03:00:00.000Z',
        shippingAddress: {},
        lines: [
          { id: 'line-1', productName: '대표 상품', quantity: 2 },
          {
            id: 'line-2',
            productName: '대표 상품',
            quantity: 3,
            canceledQty: 3,
          },
        ],
      },
    ],
    total: 1,
    page: 1,
    limit: 20,
    totalPages: 1,
  });
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  const results = await screen.findByRole('list', {
    name: 'CS 주문 검색 결과',
  });
  expect(within(results).getAllByRole('listitem')[0].textContent).toContain(
    '2줄 / 5개'
  );
  expect(screen.getByText(/취소·출고 수량은 차감하지 않습니다/)).toBeTruthy();
});

it('CS 관리에서 현재 송장번호를 독립 기준으로 고른다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('찾을 기준'), {
    target: { value: 'trackingNo' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '123456789012' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: '123456789012',
        keywordType: 'trackingNo',
      })
    );
  });
});

it('CS 관리 결과는 문자열 배송지를 표시하지 않는다', async () => {
  mockGetSalesOrders.mockResolvedValueOnce({
    data: [
      {
        id: 'so-1',
        displayOrderNo: '1001',
        channelOrderId: 'order_123',
        salesChannel: 'medusa',
        orderDate: '2026-11-27T03:00:00.000Z',
        status: 'confirmed',
        shippingAddress: 'RAW_ADDRESS_SHOULD_NOT_RENDER',
        customerName: null,
        customerPhone: null,
        lines: [],
      },
    ],
    total: 1,
  });
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  const results = await screen.findByRole('list', {
    name: 'CS 주문 검색 결과',
  });
  expect(results.textContent).not.toContain('RAW_ADDRESS_SHOULD_NOT_RENDER');
});

it('선택 주문의 상품 힌트를 결과 목록에서도 유지하고 강조한다', async () => {
  mockSearchParams = 'orderId=so-1&lineId=line-1';
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  const link = await screen.findByRole('link', { name: /20261127-1001/ });
  expect(link.getAttribute('aria-current')).toBe('true');
  expect(link.getAttribute('href')).toContain('&lineId=line-1');
});

it('CS 관리의 짧은 광범위 검색은 날짜 범위 없이 실행하지 않는다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '상' },
  });
  expect(screen.getByText(/1글자 검색은 지원하지 않습니다/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  expect(screen.getByRole('alert').textContent).toContain(
    '1글자는 검색할 수 없습니다'
  );
  expect(document.activeElement).toBe(screen.getByLabelText('검색어'));
  expect(mockGetSalesOrders).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '상품' },
  });
  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2026-12-01' },
  });
  fireEvent.change(screen.getByLabelText('주문일 끝 (선택)'), {
    target: { value: '2026-12-09' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() =>
    expect(mockGetSalesOrders).toHaveBeenCalledWith(
      expect.objectContaining({
        keyword: '상품',
        startDate: '2026-12-01',
        endDate: '2026-12-09',
      })
    )
  );
});

it('CS 내부 주문 이동 뒤에도 검색 결과와 입력을 메모리에 유지한다', async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = (show: boolean) => (
    <QueryClientProvider client={queryClient}>
      <CsSearchStateProvider>
        {show ? <CsOrderSearch management /> : <div>선택 주문</div>}
      </CsSearchStateProvider>
    </QueryClientProvider>
  );
  const rendered = render(view(true));

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.change(screen.getByLabelText('판매주문 상태'), {
    target: { value: 'confirmed' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await screen.findByRole('link', { name: /20261127-1001/ });
  fireEvent.change(screen.getByLabelText('표시 건수'), {
    target: { value: '30' },
  });
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ status: 'confirmed', limit: 30, offset: 0 })
    );
  });

  rendered.rerender(view(false));
  rendered.rerender(view(true));

  expect((screen.getByLabelText('검색어') as HTMLInputElement).value).toBe(
    '20261127-1001'
  );
  expect(
    await screen.findByRole('link', { name: /20261127-1001/ })
  ).toBeTruthy();
  expect((screen.getByLabelText('표시 건수') as HTMLSelectElement).value).toBe(
    '30'
  );
  expect(
    (screen.getByLabelText('판매주문 상태') as HTMLSelectElement).value
  ).toBe('confirmed');
});

it('CS 관리에서 오늘 범위를 직접 선택하면 날짜 검색을 적용한다', async () => {
  showSearch(true);

  fireEvent.click(screen.getByRole('button', { name: '오늘' }));
  const start = screen.getByLabelText('주문일 시작 (선택)') as HTMLInputElement;
  const end = screen.getByLabelText('주문일 끝 (선택)') as HTMLInputElement;
  expect(start.value).toBeTruthy();
  expect(end.value).toBe(start.value);

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      keyword: undefined,
      keywordType: undefined,
      startDate: start.value,
      endDate: end.value,
      unshippedOnly: true,
      missingWaybillOnly: true,
      include: 'work',
      limit: 20,
      offset: 0,
    });
  });
});

it('빠른 기간을 고른 뒤 찾기를 눌렀을 때만 그 범위로 조회한다', async () => {
  showSearch(true);

  const start = screen.getByLabelText('주문일 시작 (선택)') as HTMLInputElement;
  const end = screen.getByLabelText('주문일 끝 (선택)') as HTMLInputElement;

  for (const [label, preset] of [
    ['어제', 'yesterday'],
    ['일주일', 'week'],
    ['최근 30일', 'month'],
  ] as const) {
    fireEvent.click(screen.getByRole('button', { name: label }));
    const range = csOrderDateRange(preset);
    expect([start.value, end.value]).toEqual([range.startDate, range.endDate]);
  }

  expect(mockSearchSalesOrders).not.toHaveBeenCalled();

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  const range = csOrderDateRange('month');

  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenCalledWith({
      keyword: undefined,
      keywordType: undefined,
      startDate: range.startDate,
      endDate: range.endDate,
      unshippedOnly: true,
      missingWaybillOnly: true,
      include: 'work',
      limit: 20,
      offset: 0,
    });
  });
});

it('날짜만 넓게 검색하거나 역순 날짜를 넣으면 끝 날짜의 수정 경로를 알린다', () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2020-01-01' },
  });
  fireEvent.change(screen.getByLabelText('주문일 끝 (선택)'), {
    target: { value: '2026-12-09' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(screen.getByRole('alert').textContent).toContain('31일 이내');
  expect(document.activeElement).toBe(
    screen.getByLabelText('주문일 끝 (선택)')
  );
  expect(mockGetSalesOrders).not.toHaveBeenCalled();

  fireEvent.change(screen.getByLabelText('주문일 시작 (선택)'), {
    target: { value: '2026-12-09' },
  });
  fireEvent.change(screen.getByLabelText('주문일 끝 (선택)'), {
    target: { value: '2026-12-01' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  expect(screen.getByRole('alert').textContent).toContain(
    '시작보다 빠를 수 없습니다'
  );
  expect(document.activeElement).toBe(
    screen.getByLabelText('주문일 끝 (선택)')
  );
  expect(mockGetSalesOrders).not.toHaveBeenCalled();
});

it('CS 관리의 판매처 조건을 실제 주문 조회에 전달한다', async () => {
  showSearch(true);

  fireEvent.change(screen.getByLabelText('판매처'), {
    target: { value: 'naver' },
  });
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '20261127-1001' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await waitFor(() => {
    expect(mockGetSalesOrders).toHaveBeenCalledWith({
      keyword: '20261127-1001',
      keywordType: 'all',
      channels: ['naver'],
      csExactOrderNoFirst: true,
      include: 'work',
      limit: 20,
      offset: 0,
    });
  });
});

it('빈 검색어는 보내지 않고 조회 실패를 다시 시도할 수 있다', async () => {
  mockGetSalesOrders.mockRejectedValueOnce(new Error('offline'));
  showSearch();

  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  expect(screen.getByRole('alert').textContent).toContain(
    '검색어를 입력해 주세요'
  );
  expect(document.activeElement).toBe(screen.getByLabelText('검색어'));
  expect(mockGetSalesOrders).not.toHaveBeenCalled();
  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: 'A-1' },
  });
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));

  await screen.findByText('주문을 찾지 못했어요.');
  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  await screen.findByRole('link', { name: /20261127-1001/ });
  expect(mockGetSalesOrders).toHaveBeenCalledTimes(2);
});

it.each([
  ['문자열', 'unknown_channel'],
  ['객체', { name: 'unknown_channel', type: 'MARKETPLACE' }],
])(
  '알 수 없는 %s 채널의 원문을 검색 결과에 노출하지 않는다',
  async (_kind, salesChannel) => {
    mockGetSalesOrders.mockResolvedValueOnce({
      data: [
        {
          id: 'so-1',
          displayOrderNo: '20261127-1001',
          channelOrderId: 'order_123',
          salesChannel,
        },
      ],
      total: 1,
    });
    showSearch();

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '20261127-1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const link = await screen.findByRole('link', { name: /20261127-1001/ });
    expect(link.textContent).toContain('채널 확인 필요');
    expect(link.textContent).not.toContain('unknown_channel');
  }
);

it('CS 상세에서 직접 작업 안내와 반품 진행 내역을 보여준다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    orderDate: '2026-11-27T03:00:00.000Z',
    salesChannel: 'medusa',
    status: 'confirmed',
    totalAmount: 1000,
    shippingFee: 0,
    shippingAddress: '{}',
    lines: [],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect(await screen.findByText('자사몰')).toBeTruthy();
  expect(
    screen.queryByRole('link', { name: '주문내역에서 가능한 조치 확인' })
  ).toBeNull();
  expect(
    screen
      .getByRole('link', { name: '반품·교환 진행 내역' })
      .getAttribute('href')
  ).toBe('/cs/return-exchange?bucket=all&period=all&q=order_123');
  expect(
    screen.getByText(/상품 취소는 아래에서 영향 확인 후 진행합니다/)
  ).toBeTruthy();
  expect(screen.queryByText('내부 주문 ID')).toBeNull();

  const search = within(
    screen.getByRole('complementary', { name: '다른 주문 찾기' })
  );
  fireEvent.change(search.getByLabelText('검색어'), {
    target: { value: '다음 주문' },
  });
  fireEvent.click(search.getByRole('button', { name: '찾기' }));

  expect(
    await search.findByRole('link', { name: /20261127-1001/ })
  ).toBeTruthy();
  expect(screen.getByRole('heading', { name: 'CS 주문조회' })).toBeTruthy();
});

it.each([
  [
    'JSON 문자열',
    '{"recipientName":"RAW_RECIPIENT_SENTINEL","roadAddress":"RAW_ADDRESS_SENTINEL"}',
  ],
  ['그냥 문자열', 'RAW_ADDRESS_SENTINEL'],
])(
  '배송지가 %s이면 내부 원문을 화면에 표시하지 않는다',
  async (_label, shippingAddress) => {
    mockSearchParams = 'orderId=so-1';
    mockGetSalesOrder.mockResolvedValue({
      id: 'so-1',
      displayOrderNo: '1001',
      channelOrderId: 'order_123',
      salesChannel: 'medusa',
      status: 'confirmed',
      customerName: 'MASKED_CUSTOMER',
      shippingAddress,
      lines: [],
      fulfillmentOrder: null,
    });

    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const view = render(
      <QueryClientProvider client={client}>
        <CsOrderLookup management />
      </QueryClientProvider>
    );

    await screen.findByRole('heading', { name: '선택 주문' });
    expect(
      (await screen.findAllByText('MASKED_CUSTOMER')).length
    ).toBeGreaterThan(0);
    expect(screen.getByText('배송지 형식 확인 필요')).toBeTruthy();
    expect(view.container.textContent).not.toContain('RAW_RECIPIENT_SENTINEL');
    expect(view.container.textContent).not.toContain('RAW_ADDRESS_SENTINEL');
  }
);

it('마스킹된 객체 배송지는 정상적으로 표시한다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: {
      recipientName: 'MASKED_RECIPIENT',
      roadAddress: 'MASKED_ADDRESS',
      recipient: 'RAW_RECIPIENT_SENTINEL',
      address: 'RAW_ADDRESS_SENTINEL',
      customsCode: 'RAW_CODE_SENTINEL',
    },
    lines: [],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );

  expect(await screen.findByText('MASKED_RECIPIENT')).toBeTruthy();
  expect(screen.getByText('MASKED_ADDRESS')).toBeTruthy();
  expect(screen.queryByText('RAW_RECIPIENT_SENTINEL')).toBeNull();
  expect(screen.queryByText('RAW_ADDRESS_SENTINEL')).toBeNull();
  expect(screen.queryByText('RAW_CODE_SENTINEL')).toBeNull();
});

it('선택 주문에서 검색 결과로 돌아갈 때 선택 행에 초점을 주고 검색어를 유지한다', async () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const scrollIntoView = jest.fn();
  HTMLElement.prototype.scrollIntoView = scrollIntoView;

  try {
    showManagementWithSelectedOrder();

    const searchInput = screen.getByRole('textbox', { name: '검색어' });
    fireEvent.change(searchInput, { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));

    const results = await screen.findByRole('region', { name: '검색 결과' });
    const selected = await within(results).findByRole('link', {
      current: true,
    });
    const returnButton = await screen.findByRole('button', {
      name: '검색 결과로 이동',
    });

    returnButton.focus();
    fireEvent.click(returnButton);

    expect(document.activeElement).toBe(selected);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'start',
      behavior: 'smooth',
    });
    expect((searchInput as HTMLInputElement).value).toBe('1001');
    expect(mockSearchSalesOrders).toHaveBeenCalledTimes(1);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('감속 모션 설정에서는 결과와 상담 기록으로 즉시 이동한다', async () => {
  const originalMatchMedia = Object.getOwnPropertyDescriptor(
    window,
    'matchMedia'
  );
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  const scrollIntoView = jest.fn();
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: jest.fn(() => ({ matches: true })),
  });
  HTMLElement.prototype.scrollIntoView = scrollIntoView;

  try {
    showManagementWithSelectedOrder();

    fireEvent.change(screen.getByRole('textbox', { name: '검색어' }), {
      target: { value: '1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));
    const selected = await screen.findByRole('link', { current: true });

    fireEvent.click(screen.getByRole('button', { name: '검색 결과로 이동' }));
    expect(document.activeElement).toBe(selected);

    const contact = screen.getByRole('region', { name: '상담 기록' });
    fireEvent.click(screen.getByRole('button', { name: '상담 기록으로 이동' }));
    expect(document.activeElement).toBe(contact);
    expect(scrollIntoView).toHaveBeenCalledTimes(2);
    expect(scrollIntoView).toHaveBeenLastCalledWith({
      block: 'start',
      behavior: 'instant',
    });
  } finally {
    if (originalMatchMedia) {
      Object.defineProperty(window, 'matchMedia', originalMatchMedia);
    } else {
      Reflect.deleteProperty(window, 'matchMedia');
    }
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('선택 주문의 주문일시는 서울 시간으로 표시한다', async () => {
  showManagementWithSelectedOrder();

  const orderDate = (await screen.findByText('주문일시')).parentElement;
  expect(orderDate?.textContent).toContain('2026. 11. 27.');
  expect(orderDate?.textContent).toContain('오후 12:00');
});

it('검색 결과가 아직 없으면 검색 영역에 초점을 돌린다', async () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    showManagementWithSelectedOrder();

    fireEvent.click(
      await screen.findByRole('button', { name: '검색 결과로 이동' })
    );

    expect(document.activeElement).toBe(
      screen.getByRole('region', { name: '주문 찾기' })
    );
    expect(mockSearchSalesOrders).not.toHaveBeenCalled();
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('선택 행이 다른 페이지에 있어도 검색 결과와 현재 쪽을 유지한다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [
      {
        id: 'so-2',
        displayOrderNo: '1002',
        channelOrderId: 'order_456',
        salesChannel: 'medusa',
        orderDate: '2026-11-27T03:00:00.000Z',
        status: 'confirmed',
        lines: [],
        shippingAddress: {},
      },
    ],
    total: 21,
    page: 1,
    limit: 20,
    totalPages: 2,
  });

  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    showManagementWithSelectedOrder();

    const searchInput = screen.getByRole('textbox', { name: '검색어' });
    fireEvent.change(searchInput, { target: { value: '1001' } });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));
    await screen.findByText('검색 결과 21건');

    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await waitFor(() => {
      expect(mockSearchSalesOrders).toHaveBeenCalledWith(
        expect.objectContaining({ offset: 20 })
      );
    });

    fireEvent.click(
      await screen.findByRole('button', { name: '검색 결과로 이동' })
    );

    const results = screen.getByRole('region', { name: '검색 결과' });
    expect(document.activeElement).toBe(results);
    expect(screen.getByText('2쪽')).toBeTruthy();
    expect((searchInput as HTMLInputElement).value).toBe('1001');
    expect(screen.getByRole('heading', { name: '선택 주문' })).toBeTruthy();
    expect(mockSearchSalesOrders).toHaveBeenCalledTimes(2);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('판매주문 상태를 바꿔 다시 찾으면 첫 쪽으로 돌아가고 선택 주문을 유지한다', async () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    showManagementWithSelectedOrder();
    mockGetSalesOrders.mockImplementation(async (query: unknown) => {
      const filter = query as {
        status?: string;
        limit: number;
        offset: number;
      };
      const changed = filter.status === 'cancelled';

      return {
        data: [
          {
            id: changed ? 'so-2' : 'so-1',
            displayOrderNo: changed ? '1002' : '1001',
            channelOrderId: 'order_123',
            salesChannel: 'medusa',
            orderDate: '2026-11-27T03:00:00.000Z',
            status: changed ? 'cancelled' : 'confirmed',
            shippingAddress: {},
            lines: [],
          },
        ],
        total: 21,
        page: Math.floor(filter.offset / filter.limit) + 1,
        limit: filter.limit,
        totalPages: 2,
      };
    });

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '1001' },
    });
    fireEvent.click(screen.getByLabelText('자세히 찾기'));
    fireEvent.change(screen.getByLabelText('추가 검색 기준'), {
      target: { value: 'product' },
    });
    fireEvent.change(screen.getByLabelText('추가 검색어'), {
      target: { value: '대표 상품' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));
    await screen.findByText('검색 결과 21건');
    fireEvent.click(screen.getByRole('button', { name: '다음' }));
    await screen.findByText('2쪽');

    fireEvent.change(screen.getByLabelText('판매주문 상태'), {
      target: { value: 'cancelled' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));
    await waitFor(() => {
      expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({
          keyword: '1001',
          secondaryKeyword: '대표 상품',
          secondaryKeywordType: 'product',
          status: 'cancelled',
          limit: 20,
          offset: 0,
        })
      );
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole('region', { name: '검색 결과' })).queryByRole(
          'link',
          { current: true }
        )
      ).toBeNull();
    });

    const results = screen.getByRole('region', { name: '검색 결과' });
    expect(
      await screen.findByRole('heading', { name: '선택 주문' })
    ).toBeTruthy();
    expect(screen.getByText('1쪽')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '검색 결과로 이동' }));
    expect(document.activeElement).toBe(results);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('CS 결과 표시 건수를 바꾸면 첫 쪽부터 새 크기로 조회한다', async () => {
  mockGetSalesOrders.mockResolvedValue({
    data: [],
    total: 61,
    page: 1,
    limit: 20,
    totalPages: 4,
  });
  showSearch(true);

  fireEvent.change(screen.getByLabelText('검색어'), {
    target: { value: '1001' },
  });
  fireEvent.click(screen.getByLabelText('자세히 찾기'));
  fireEvent.change(screen.getByLabelText('추가 검색 기준'), {
    target: { value: 'product' },
  });
  fireEvent.change(screen.getByLabelText('추가 검색어'), {
    target: { value: '대표 상품' },
  });
  fireEvent.change(screen.getByLabelText('판매주문 상태'), {
    target: { value: 'confirmed' },
  });
  fireEvent.click(screen.getByRole('button', { name: '일주일' }));
  fireEvent.click(screen.getByRole('button', { name: '찾기' }));
  await screen.findByText('검색 결과 61건');

  const pageSize = screen.getByLabelText('표시 건수') as HTMLSelectElement;
  expect(
    Array.from(pageSize.options).map((option) => option.textContent)
  ).toEqual(['10건', '20건', '30건', '50건']);
  expect(pageSize.value).toBe('20');

  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 20, offset: 20 })
    );
  });
  expect(await screen.findByText('2쪽')).toBeTruthy();

  fireEvent.change(pageSize, { target: { value: '30' } });
  const range = csOrderDateRange('week');
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({
        limit: 30,
        offset: 0,
        keyword: '1001',
        secondaryKeyword: '대표 상품',
        secondaryKeywordType: 'product',
        status: 'confirmed',
        startDate: range.startDate,
        endDate: range.endDate,
      })
    );
  });
  expect(await screen.findByText('1쪽')).toBeTruthy();
  expect((screen.getByLabelText('추가 검색어') as HTMLInputElement).value).toBe(
    '대표 상품'
  );
  expect(
    (screen.getByLabelText('판매주문 상태') as HTMLSelectElement).value
  ).toBe('confirmed');

  fireEvent.click(screen.getByRole('button', { name: '다음' }));
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 30, offset: 30 })
    );
  });
  expect((screen.getByLabelText('검색어') as HTMLInputElement).value).toBe(
    '1001'
  );

  fireEvent.change(pageSize, { target: { value: '50' } });
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 50, offset: 0 })
    );
  });
  fireEvent.click(await screen.findByRole('button', { name: '다음' }));
  await waitFor(() => {
    expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
      expect.objectContaining({ limit: 50, offset: 50 })
    );
  });
  expect(await screen.findByText('2쪽')).toBeTruthy();
  expect(
    screen.getByRole('button', { name: '다음' }).hasAttribute('disabled')
  ).toBe(true);
});

it('표시 건수 변경으로 선택 주문이 첫 쪽 밖에 있으면 결과 영역으로 복귀한다', async () => {
  const originalScrollIntoView = HTMLElement.prototype.scrollIntoView;
  HTMLElement.prototype.scrollIntoView = jest.fn();

  try {
    showManagementWithSelectedOrder();
    mockGetSalesOrders.mockImplementation(async (query: unknown) => {
      const limit = (query as { limit: number }).limit;

      return {
        data: [
          {
            id: limit === 10 ? 'so-2' : 'so-1',
            displayOrderNo: limit === 10 ? '1002' : '1001',
            channelOrderId: 'order_123',
            salesChannel: 'medusa',
            status: 'confirmed',
            shippingAddress: {},
            lines: [],
          },
        ],
        total: 21,
        page: 1,
        limit,
        totalPages: Math.ceil(21 / limit),
      };
    });

    fireEvent.change(screen.getByLabelText('검색어'), {
      target: { value: '1001' },
    });
    fireEvent.click(screen.getByRole('button', { name: '찾기' }));
    const results = await screen.findByRole('region', { name: '검색 결과' });
    expect(within(results).getByRole('link', { current: true })).toBeTruthy();

    fireEvent.change(screen.getByLabelText('표시 건수'), {
      target: { value: '10' },
    });
    await waitFor(() => {
      expect(mockSearchSalesOrders).toHaveBeenLastCalledWith(
        expect.objectContaining({ limit: 10, offset: 0 })
      );
    });
    await waitFor(() => {
      expect(
        within(screen.getByRole('region', { name: '검색 결과' })).queryByRole(
          'link',
          { current: true }
        )
      ).toBeNull();
    });
    const resizedResults = screen.getByRole('region', {
      name: '검색 결과',
    });
    expect(screen.getByRole('heading', { name: '선택 주문' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '검색 결과로 이동' }));
    expect(document.activeElement).toBe(resizedResults);
  } finally {
    HTMLElement.prototype.scrollIntoView = originalScrollIntoView;
  }
});

it('다른 주문을 열면 읽기 전용 연락 기록과 메모가 그 주문 것으로 바뀐다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(async (id) => ({
    id,
    displayOrderNo: id,
    channelOrderId: id,
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    memo: `${id} 메모`,
    lines: [],
    fulfillmentOrder: null,
  }));

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await screen.findByText('so-1 메모');
  expect(
    screen.getByLabelText('읽기 전용 연락 기록').getAttribute('data-order-id')
  ).toBe('so-1');
  expect(screen.queryByRole('button', { name: '메모 적기' })).toBeNull();

  mockSearchParams = 'orderId=so-2';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(
      screen.getByLabelText('읽기 전용 연락 기록').getAttribute('data-order-id')
    ).toBe('so-2');
  });
  expect(await screen.findByText('so-2 메모')).toBeTruthy();
  expect(screen.queryByText('so-1 메모')).toBeNull();

  mockSearchParams = 'orderId=so-1';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await waitFor(() => {
    expect(
      screen.getByLabelText('읽기 전용 연락 기록').getAttribute('data-order-id')
    ).toBe('so-1');
  });
  expect(await screen.findByText('so-1 메모')).toBeTruthy();
  expect(screen.queryByText('so-2 메모')).toBeNull();
});

it('관리 화면은 기록 유형을 고를 때 한 입력만 보이고 각 초안을 보존한다', async () => {
  showManagementWithSelectedOrder();

  const records = await screen.findByRole('region', { name: '상담 기록' });
  const types = within(records).getByRole('group', { name: '기록 유형' });

  fireEvent.change(within(records).getByLabelText('테스트 연락 초안'), {
    target: { value: '통화 초안' },
  });
  expect(within(records).queryByLabelText('테스트 메모 초안')).toBeNull();

  fireEvent.click(within(types).getByRole('button', { name: '메모' }));
  expect(within(records).queryByLabelText('테스트 연락 초안')).toBeNull();
  fireEvent.change(within(records).getByLabelText('테스트 메모 초안'), {
    target: { value: '메모 초안' },
  });

  fireEvent.click(within(types).getByRole('button', { name: '통화' }));
  expect(
    within(records).getByLabelText<HTMLInputElement>('테스트 연락 초안').value
  ).toBe('통화 초안');
  expect(within(records).queryByLabelText('테스트 메모 초안')).toBeNull();

  fireEvent.click(within(types).getByRole('button', { name: '상담 접수' }));
  expect(within(records).queryByLabelText('테스트 연락 초안')).toBeNull();
  expect(within(records).queryByLabelText('테스트 메모 초안')).toBeNull();
  expect(
    within(records).getByRole('region', { name: '주문 상담 접수' })
  ).toBeTruthy();

  fireEvent.click(
    within(types).getByRole('button', { name: '메모 · 적던 글 있음' })
  );
  expect(
    within(records).queryByRole('region', { name: '주문 상담 접수' })
  ).toBeNull();
  expect(
    within(records).getByLabelText<HTMLInputElement>('테스트 메모 초안').value
  ).toBe('메모 초안');
});

it('관리 계정이 바뀌면 이전 담당자의 화면 초안을 지운다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const show = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  const view = render(show());

  fireEvent.change(await screen.findByLabelText('테스트 연락 초안'), {
    target: { value: '앞 담당자 통화 초안' },
  });
  mockUserId = 'user-b';
  view.rerender(show());

  await waitFor(() =>
    expect(
      screen.getByLabelText<HTMLInputElement>('테스트 연락 초안').value
    ).toBe('')
  );
});

it('관리 초안은 주문 A→B→A와 같은 주문의 상품 전환에 남고 화면 이탈을 확인한다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(async (id) => ({
    id,
    displayOrderNo: String(id),
    channelOrderId: String(id),
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [{ id: 'line-a', productName: '상품', quantity: 1 }],
    fulfillmentOrder: null,
  }));

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const show = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  const view = render(show());
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);

  await screen.findByLabelText('테스트 연락 초안');
  fireEvent.change(screen.getByLabelText('테스트 연락 초안'), {
    target: { value: '저장 전 연락' },
  });
  fireEvent.click(
    within(screen.getByRole('group', { name: '기록 유형' })).getByRole(
      'button',
      { name: '메모' }
    )
  );
  fireEvent.change(screen.getByLabelText('테스트 메모 초안'), {
    target: { value: '저장 전 메모' },
  });
  fireEvent.click(
    within(screen.getByRole('group', { name: '기록 유형' })).getByRole(
      'button',
      { name: '통화' }
    )
  );

  mockSearchParams = 'orderId=so-1&lineId=line-a';
  view.rerender(show());
  expect(
    (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
  ).toBe('저장 전 연락');
  expect(confirm).not.toHaveBeenCalled();

  mockSearchParams = 'orderId=so-2';
  view.rerender(show());
  await waitFor(() => {
    expect(
      (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
    ).toBe('');
  });
  expect(confirm).not.toHaveBeenCalled();

  mockSearchParams = 'orderId=so-1';
  view.rerender(show());
  await waitFor(() => {
    expect(
      (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
    ).toBe('저장 전 연락');
  });
  fireEvent.click(
    within(screen.getByRole('group', { name: '기록 유형' })).getByRole(
      'button',
      { name: '메모 · 적던 글 있음' }
    )
  );
  expect(
    (screen.getByLabelText('테스트 메모 초안') as HTMLInputElement).value
  ).toBe('저장 전 메모');

  const unload = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(unload);
  expect(unload.defaultPrevented).toBe(true);

  const go = jest.fn();
  guardedNavigate(go);
  expect(confirm).toHaveBeenCalledTimes(1);
  expect(go).not.toHaveBeenCalled();

  confirm.mockRestore();
  view.unmount();
});

it('관리 작업대는 머리줄 아래 왼쪽 작업과 오른쪽 상담·다른 주문·전체 기록을 각각 한 열에 묶는다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup
        management
        rightRail={<div aria-label="전체 CS 기록">목록 유지</div>}
      />
    </QueryClientProvider>
  );

  const heading = await screen.findByRole('heading', { name: '선택 주문' });
  const grid = heading.parentElement?.parentElement;
  const left = grid?.children[1];
  const right = grid?.children[2];

  expect(grid?.children).toHaveLength(3);
  expect(left?.className).toContain('flex');
  expect(left?.textContent).toContain('주문 정보');
  expect(right?.className).toContain('flex');
  expect(right?.querySelector('#cs-contact')).toBeTruthy();
  expect(
    right?.querySelector('[aria-label="같은 고객의 다른 주문"]')
  ).toBeTruthy();
  expect(right?.querySelector('[aria-label="전체 CS 기록"]')).toBeTruthy();
  expect(right?.className).not.toContain('row-start');
  expect(right?.querySelector('#cs-contact')?.className).not.toContain(
    'row-start'
  );

  view.unmount();
});

it('주문을 불러오는 동안에도 전체 기록 칸을 내리지 않는다', () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(() => new Promise(() => {}));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup
        management
        rightRail={<div aria-label="전체 CS 기록">목록 유지</div>}
      />
    </QueryClientProvider>
  );

  expect(screen.getByText('주문 정보를 불러오는 중…')).toBeTruthy();
  expect(screen.getByText('목록 유지')).toBeTruthy();
  view.unmount();
});

it('주문 조회가 실패해도 전체 기록 칸을 쓰고 실패를 없는 주문으로 단정하지 않는다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockRejectedValue(new Error('read failed'));
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup
        management
        rightRail={<div aria-label="전체 CS 기록">목록 유지</div>}
      />
    </QueryClientProvider>
  );

  expect(
    await screen.findByText('주문 정보를 읽지 못했습니다. 다시 불러와 주세요.')
  ).toBeTruthy();
  expect(screen.getByText('목록 유지')).toBeTruthy();
});

it('관리 주문 B에서 뒤로 A로 가면 초안을 보존하고 작업대 밖으로 나갈 때만 묻는다', async () => {
  window.history.replaceState({}, '', '/order/history');
  window.history.pushState({}, '', '/cs/management?orderId=so-1');
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockImplementation(async (id) => ({
    id,
    displayOrderNo: String(id),
    channelOrderId: String(id),
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [],
    fulfillmentOrder: null,
  }));

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const show = () => (
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  const view = render(show());
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(false);

  await screen.findByLabelText('테스트 연락 초안');
  fireEvent.change(screen.getByLabelText('테스트 연락 초안'), {
    target: { value: 'A의 미저장 연락' },
  });
  expect(window.history.state?.timeSaleGuard).toBe(true);

  window.history.pushState({}, '', '/cs/management?orderId=so-2');
  mockSearchParams = 'orderId=so-2';
  view.rerender(show());
  await waitFor(() => {
    expect(
      (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
    ).toBe('');
  });

  window.history.back();
  await waitFor(() => {
    expect(window.location.search).toBe('?orderId=so-1');
  });
  expect(window.history.state?.timeSaleGuard).toBe(true);
  mockSearchParams = 'orderId=so-1';
  view.rerender(show());
  expect(
    (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
  ).toBe('A의 미저장 연락');
  expect(confirm).not.toHaveBeenCalled();

  window.history.back();
  await waitFor(() => expect(confirm).toHaveBeenCalledTimes(1));
  expect(window.history.state?.timeSaleGuard).toBe(true);
  expect(
    (screen.getByLabelText('테스트 연락 초안') as HTMLInputElement).value
  ).toBe('A의 미저장 연락');

  confirm.mockRestore();
  view.unmount();
  window.history.replaceState({}, '', '/');
});

describe('저장 전 작업 입력이 있을 때 뒤로·앞으로 가기', () => {
  // jsdom 에는 Navigation API 가 없다. 브라우저처럼 이동하기 전에 navigate 를 보내고 취소 여부를 본다.
  function traverse(navigation: EventTarget, url: string, cancelable = true) {
    const event = Object.assign(new Event('navigate', { cancelable }), {
      navigationType: 'traverse',
      destination: { url: new URL(url, window.location.href).href },
    });
    navigation.dispatchEvent(event);

    return event.defaultPrevented ? 'stay' : 'go';
  }

  async function openWithInput(answer: boolean) {
    const navigation = new EventTarget();
    Object.defineProperty(window, 'navigation', {
      configurable: true,
      value: navigation,
    });
    HTMLElement.prototype.scrollIntoView = jest.fn();
    window.history.replaceState({}, '', '/cs/management?orderId=so-2');
    mockSearchParams = 'orderId=so-2';
    mockGetSalesOrder.mockImplementation(async (id) => ({
      ...twoLineOrder(),
      id,
    }));
    const permission = jest
      .spyOn(permissionHooks, 'usePermissions')
      .mockReturnValue({
        status: 'ready',
        roles: [],
        permissions: new Set(['order.order.edit', 'order.order.cancel']),
      });
    const confirm = jest.spyOn(window, 'confirm').mockReturnValue(answer);
    const view = render(
      <QueryClientProvider
        client={
          new QueryClient({ defaultOptions: { queries: { retry: false } } })
        }
      >
        <CsOrderLookup management />
      </QueryClientProvider>
    );
    const open = await screen.findByRole<HTMLButtonElement>('button', {
      name: '상품 취소하기',
    });
    await waitFor(() => expect(open.disabled).toBe(false));
    fireEvent.click(open);
    const quantity = () =>
      within(
        document.getElementById('cs-cancel-line') as HTMLElement
      ).getByRole<HTMLInputElement>('spinbutton', { name: '수량' });
    fireEvent.change(quantity(), { target: { value: '2' } });

    return {
      navigation,
      confirm,
      quantity,
      close: () => {
        view.unmount();
        confirm.mockRestore();
        permission.mockRestore();
        Reflect.deleteProperty(window, 'navigation');
        window.history.replaceState({}, '', '/');
      },
    };
  }

  it('다른 주문으로 가기를 거절하면 이동 자체를 취소하고 입력을 남긴다', async () => {
    const page = await openWithInput(false);

    expect(traverse(page.navigation, '/cs/management?orderId=so-1')).toBe(
      'stay'
    );
    expect(page.confirm).toHaveBeenCalledTimes(1);
    expect(page.confirm.mock.calls[0][0]).toContain('(취소 입력)이 버려집니다');
    expect(page.quantity().value).toBe('2');
    page.close();
  });

  it('허용하면 막지 않고, 같은 주문 안의 이동과 화면 밖 이동은 여기서 묻지 않는다', async () => {
    const page = await openWithInput(true);

    expect(
      traverse(page.navigation, '/cs/management?orderId=so-2&csCaseId=c1')
    ).toBe('go');
    expect(traverse(page.navigation, '/order/history')).toBe('go');
    expect(page.confirm).not.toHaveBeenCalled();

    expect(traverse(page.navigation, '/cs/management?orderId=so-1')).toBe('go');
    expect(page.confirm).toHaveBeenCalledTimes(1);
    page.close();
  });

  it('화면이 닫히면 더 듣지 않는다', async () => {
    const page = await openWithInput(false);
    page.close();
    page.confirm.mockClear();

    expect(traverse(page.navigation, '/cs/management?orderId=so-1')).toBe('go');
  });
});

describe('메뉴로 옮겨 갈 때의 관리 초안', () => {
  function searchMenu(title: string) {
    fireEvent.change(screen.getByPlaceholderText('메뉴 검색'), {
      target: { value: title },
    });
    fireEvent.click(screen.getByRole('option', { name: /^\[메뉴\]/ }));
  }

  function openMobileMenu(title: string) {
    fireEvent.click(screen.getByLabelText('메뉴 열기'));
    fireEvent.click(
      within(screen.getByRole('dialog')).getByRole('button', { name: title })
    );
  }

  it.each([
    ['메뉴 검색', searchMenu],
    ['모바일 메뉴', openMobileMenu],
  ])(
    '%s 로 같은 작업대를 고르면 남기고, 다른 화면을 고르면 묻는다',
    async (_, pick) => {
      global.ResizeObserver = class {
        observe() {}
        unobserve() {}
        disconnect() {}
      };
      Element.prototype.scrollIntoView = jest.fn();
      window.history.replaceState({}, '', '/cs/management?orderId=so-1');
      const permission = jest
        .spyOn(permissionHooks, 'usePermissions')
        .mockReturnValue({
          status: 'ready',
          roles: [],
          permissions: new Set(['order.order.read']),
        });
      const confirm = jest.spyOn(window, 'confirm').mockReturnValue(true);
      showManagementWithSelectedOrder();
      render(
        <>
          <HeaderSearch />
          <MobileNav
            activeMenu="customer-service"
            address=""
            onMenuChange={jest.fn()}
          />
        </>
      );
      fireEvent.change(await screen.findByLabelText('테스트 연락 초안'), {
        target: { value: '저장 전 연락' },
      });

      expect(window.history.state).toHaveProperty('timeSaleGuard', true);

      pick('CS 관리');

      expect(confirm).not.toHaveBeenCalled();
      expect(mockPush).toHaveBeenCalledWith('/cs/management');
      expect(screen.getByLabelText('테스트 연락 초안')).toHaveProperty(
        'value',
        '저장 전 연락'
      );

      confirm.mockReturnValue(false);
      pick('주문조회');

      expect(confirm).toHaveBeenCalledTimes(1);
      expect(mockPush).not.toHaveBeenCalledWith('/cs');
      expect(mockReplace).not.toHaveBeenCalledWith('/cs');

      confirm.mockRestore();
      permission.mockRestore();
      cleanup();
      window.history.replaceState({}, '', '/');
    }
  );
});

it('같은 상품의 두 줄 중 URL의 실제 라인 ID 한 줄만 강조한다', async () => {
  mockSearchParams = 'orderId=so-1&lineId=line-b';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    displayOrderNo: '1001',
    channelOrderId: 'order_123',
    orderDate: '2026-11-27T03:00:00.000Z',
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [
      {
        id: 'line-a',
        variantId: 'same',
        productName: '같은 상품',
        quantity: 1,
      },
      {
        id: 'line-b',
        variantId: 'same',
        productName: '같은 상품',
        quantity: 2,
      },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  await screen.findByRole('status');
  const selected = view.container.querySelectorAll(
    '[data-cs-target-line="true"]'
  );

  expect(selected).toHaveLength(1);
  expect(selected[0].textContent).toContain('2');

  const scroll = jest.fn();
  Object.defineProperty(selected[0], 'scrollIntoView', { value: scroll });
  const jump = screen.getByRole('button', { name: '선택 상품으로 이동' });

  fireEvent.click(jump);
  expect(scroll).toHaveBeenCalledWith({ block: 'center' });
  expect(document.activeElement).toBe(selected[0]);

  jump.focus();
  await userEvent.keyboard('{Enter}');
  expect(scroll).toHaveBeenCalledTimes(2);
  expect(document.activeElement).toBe(selected[0]);
});

it('다른 주문의 라인 ID는 고르지 않고 내부 ID도 오류 화면에 보이지 않는다', async () => {
  mockSearchParams = 'orderId=so-1&lineId=other-order-line';
  mockGetSalesOrder.mockResolvedValue({
    id: 'so-1',
    channelOrderId: 'order_123',
    salesChannel: 'medusa',
    status: 'confirmed',
    shippingAddress: '{}',
    lines: [
      { id: 'line-a', variantId: 'same', productName: '상품', quantity: 1 },
    ],
    fulfillmentOrder: null,
  });

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect((await screen.findByRole('alert')).textContent).toContain(
    '확인하지 못했습니다'
  );
  expect(
    view.container.querySelector('[data-cs-target-line="true"]')
  ).toBeNull();
  expect(view.container.textContent).not.toContain('other-order-line');

  mockSearchParams = 'orderId=wrong-order';
  view.rerender(
    <QueryClientProvider client={client}>
      <CsOrderLookup />
    </QueryClientProvider>
  );

  expect(
    await screen.findByText('주문 정보를 읽지 못했습니다. 다시 불러와 주세요.')
  ).toBeTruthy();
  expect(view.container.textContent).not.toContain('wrong-order');
});

// 로그아웃 표시는 다음 페이지까지 남으므로 이 파일의 마지막에 둔다
it('로그아웃에 성공해 떠날 때는 적던 글이 있어도 이동을 막지 않는다', async () => {
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue(twoLineOrder());
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(
    <QueryClientProvider client={client}>
      <CsOrderLookup management />
    </QueryClientProvider>
  );
  fireEvent.change(await screen.findByLabelText('테스트 연락 초안'), {
    target: { value: '저장 전 연락' },
  });

  const before = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(before);
  expect(before.defaultPrevented).toBe(true);

  discardCsDraftsOnSignout();

  const after = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(after);
  expect(after.defaultPrevented).toBe(false);
});

it('CS 작업대에서 발송한 자사몰 주문의 반품·교환 접수 창을 바로 연다', async () => {
  const permission = jest
    .spyOn(permissionHooks, 'usePermissionCheck')
    .mockReturnValue({
      can: () => true,
      isPermissionLoading: false,
      canRun: () => true,
      blockedReason: () => null,
    });
  mockSearchParams = 'orderId=so-1';
  mockGetSalesOrder.mockResolvedValue({
    ...twoLineOrder(),
    channelOrderId: 'order_123',
    shipmentPhase: 'shipping',
  });

  try {
    renderLineManagement();
    fireEvent.click(
      await screen.findByRole('button', { name: '반품·교환 접수하기' })
    );

    expect(
      screen
        .getByRole('dialog', { name: '반품·교환 접수' })
        .getAttribute('data-order-id')
    ).toBe('order_123');
  } finally {
    permission.mockRestore();
  }
});
