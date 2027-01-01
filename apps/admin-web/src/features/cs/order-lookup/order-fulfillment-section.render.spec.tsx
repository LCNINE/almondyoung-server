/**
 * @jest-environment jsdom
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { OrderFulfillmentSection } from './order-fulfillment-section';
import type { AllocationTierDialogTarget } from '@/features/order/allocation-tier/allocation-tier-dialog';
import { orderQueryKeys } from '@/lib/services/orders/query-keys';
import { salesOrderStatusLabel } from './order-status-label';
import type { OrderActionReadinessView } from './order-action-readiness.client';
import { rememberPending } from '@/features/order/fulfillments/detail/shipment-action-pending';

const mockShipments = jest.fn();
const mockDetail = jest.fn();
const mockInvalidateQueries = jest.fn();
const mockTierPreview = jest.fn();
const mockChangeTier = jest.fn();
const mockFetchShipments = jest.fn();
const mockHoldCommand = jest.fn();
const mockReadHoldScope = jest.fn();
let mockUseRealTierDialog = false;
let mockUseRealHoldDialog = false;
let mockUseActualShipmentQuery = false;
let mockPermissions: string[] = [];
let mockPermissionStatus: 'ready' | 'loading' | 'error' = 'ready';

jest.mock('@tanstack/react-query', () => ({
  ...jest.requireActual('@tanstack/react-query'),
  useQueryClient: () =>
    mockUseActualShipmentQuery
      ? jest
          .requireActual<
            typeof import('@tanstack/react-query')
          >('@tanstack/react-query')
          .useQueryClient()
      : { invalidateQueries: mockInvalidateQueries },
}));

jest.mock('@/lib/services/orders/queries', () => ({
  useFulfillmentShipments: (foId: string, options?: { enabled?: boolean }) => {
    if (mockUseActualShipmentQuery) {
      return jest
        .requireActual<
          typeof import('@tanstack/react-query')
        >('@tanstack/react-query')
        .useQuery({
          queryKey: orderQueryKeys.fulfillmentShipments(foId),
          queryFn: () => mockFetchShipments(foId),
          enabled: options?.enabled,
          retry: false,
          staleTime: 300_000,
        });
    }

    return mockShipments(foId, options);
  },
  useShipmentDetail: (...args: unknown[]) => mockDetail(...args),
  useConsolidationProgress: () => ({
    data: null,
    isSuccess: true,
    isError: false,
  }),
  useAllocationTierPreview: () => mockTierPreview(),
}));

jest.mock('@/lib/services/orders/mutations', () => ({
  useChangeAllocationTier: Object.assign(
    () => ({ mutateAsync: mockChangeTier, isPending: false }),
    { permission: ['fulfillment.order.write'] }
  ),
  useShipHold: Object.assign(
    () => ({ mutateAsync: mockHoldCommand, isPending: false }),
    {
      permission: ['fulfillment.order.hold'],
    }
  ),
}));
jest.mock('@/lib/services/cs-intakes/mutations', () => ({
  useCreateCsIntake: jest.fn(),
}));
jest.mock('./cs-ship-hold-scope', () => ({
  readCsShipHoldScope: () => mockReadHoldScope(),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissions: () => ({
    status: mockPermissionStatus,
    permissions: new Set(mockPermissions),
  }),
  useCanRun: () => ({ status: 'ready', allowed: true }),
}));
let mockCanRun = true;
jest.mock('@/components/auth/can', () => ({
  Can: ({ children }: { children: React.ReactNode }) =>
    mockCanRun ? children : null,
}));
jest.mock('@/features/order/allocation-tier/allocation-tier-dialog', () => ({
  AllocationTierDialog: ({
    target,
    onClose,
    onUnsettledChange,
  }: {
    target: AllocationTierDialogTarget | null;
    onClose: (reason?: 'completed' | 'dismissed') => void;
    onUnsettledChange?: (unsettled: boolean) => void;
  }) => {
    if (mockUseRealTierDialog) {
      const RealTierDialog = jest.requireActual<
        typeof import('@/features/order/allocation-tier/allocation-tier-dialog')
      >(
        '@/features/order/allocation-tier/allocation-tier-dialog'
      ).AllocationTierDialog;

      return (
        <RealTierDialog
          target={target}
          onClose={onClose}
          onUnsettledChange={onUnsettledChange}
        />
      );
    }

    return (
      target && (
        <>
          <div role="dialog">{`${target.orderText} ${target.fulfillmentOrderId} ${target.tier} 순위 창`}</div>
          <button type="button" onClick={() => onUnsettledChange?.(true)}>
            순위 전송 중 검사
          </button>
          <button type="button" onClick={() => onUnsettledChange?.(false)}>
            순위 결과 확인 검사
          </button>
        </>
      )
    );
  },
}));
jest.mock('./cs-ship-hold-dialog', () => ({
  CsShipHoldDialog: ({
    shipmentId,
    orderId,
    orderNo,
    onStartIntake,
    onUnsettledChange,
    onDone,
    onClose,
  }: {
    shipmentId: string;
    orderId: string;
    orderNo?: string;
    onStartIntake?: (reason: 'standard' | 'order_edit' | 'other') => void;
    onUnsettledChange?: (unsettled: boolean) => void;
    onDone: () => Promise<void>;
    onClose: () => void;
  }) => {
    if (mockUseRealHoldDialog) {
      const RealHoldDialog = jest.requireActual<
        typeof import('./cs-ship-hold-dialog')
      >('./cs-ship-hold-dialog').CsShipHoldDialog;

      return (
        <RealHoldDialog
          shipmentId={shipmentId}
          orderId={orderId}
          orderNo={orderNo}
          onStartIntake={onStartIntake}
          onUnsettledChange={onUnsettledChange}
          onDone={onDone}
          onClose={onClose}
        />
      );
    }

    const [message, setMessage] = jest
      .requireActual<typeof import('react')>('react')
      .useState('');
    const [unknown, setUnknown] = jest
      .requireActual<typeof import('react')>('react')
      .useState(false);

    return (
      <div role="dialog">
        보류 범위 판매주문 {orderId} 주문번호 {orderNo} 상자 {shipmentId}
        {message && <p role="status">{message}</p>}
        <input aria-label="보류 메모 검사" />
        <button type="button" onClick={() => onUnsettledChange?.(true)}>
          전송 중 검사
        </button>
        <button
          type="button"
          onClick={() => {
            setUnknown(true);
            onUnsettledChange?.(true);
          }}
        >
          결과 확인 검사
        </button>
        <button
          type="button"
          onClick={() => {
            void onDone().catch(() =>
              setMessage(
                '변경은 저장됐지만 상자 목록을 다시 불러오지 못했어요.'
              )
            );
          }}
        >
          저장 뒤 재조회
        </button>
        {message && onStartIntake && (
          <button type="button" onClick={() => onStartIntake?.('standard')}>
            CS 건도 접수
          </button>
        )}
        <button
          type="button"
          onClick={() => {
            onClose();
            if (unknown) void onDone();
          }}
        >
          닫기
        </button>
        {onStartIntake && (
          <button type="button" onClick={() => onStartIntake('standard')}>
            접수 연결 검사
          </button>
        )}
      </div>
    );
  },
}));

jest.mock('./order-shortage-notice', () => ({
  OrderShortageNotice: (props: {
    orderId: string;
    fulfillmentOrderId: string;
    boxes: { id: string }[];
  }) => (
    <div>
      부족 안내 {props.orderId} {props.fulfillmentOrderId}{' '}
      {props.boxes.map((b) => b.id).join(',')}
    </div>
  ),
}));

Element.prototype.hasPointerCapture = () => false;
Element.prototype.scrollIntoView = () => {};

let mockGateStatus: 'ready' | 'loading' | 'error' = 'ready';

jest.mock('@/features/main/read-gate', () => ({
  useReadGate: (anyOf: readonly string[]) => {
    const allowed = anyOf.some((p) => mockPermissions.includes(p));
    const ready = mockGateStatus === 'ready';
    return {
      enabled: ready && allowed,
      pending: mockGateStatus === 'loading',
      failed: mockGateStatus === 'error',
      hiddenReason: ready && !allowed ? 'x' : null,
    };
  },
}));

jest.mock(
  '@/features/order/fulfillments/detail/pending-request-notice',
  () => ({
    PendingRequestNotice: ({ request }: { request: { action: string } }) => (
      <div role="status">남은 {request.action} 요청</div>
    ),
  })
);

jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () =>
    function TimelineStub({
      order,
    }: {
      order: { orderId: string; orderNo: string };
    }) {
      return (
        <div>
          이력 창 {order.orderId} {order.orderNo}
        </div>
      );
    },
}));

const fo = { id: 'fo-1', status: 'shipped' };

beforeEach(() => {
  window.localStorage.clear();
  mockCanRun = true;
  mockUseRealTierDialog = false;
  mockUseRealHoldDialog = false;
  mockUseActualShipmentQuery = false;
  mockInvalidateQueries.mockReset();
  mockChangeTier.mockReset();
  mockTierPreview.mockReset();
  mockFetchShipments.mockReset();
  mockHoldCommand.mockReset();
  mockReadHoldScope.mockReset();
  mockShipments.mockReset();
  mockGateStatus = 'ready';
  mockPermissionStatus = 'ready';
  mockPermissions = ['fulfillment.order.read', 'fulfillment.shipment.read'];
  mockDetail.mockReset();
  mockDetail.mockImplementation((id: string) => ({
    data: {
      id,
      status: 'draft',
      supplierId: null,
      lines: [{ qty: 2 }],
      waybills: [],
      dispatchAttempts: [],
    },
    isPending: false,
    isError: false,
  }));
  mockShipments.mockReturnValue({
    data: [
      { id: 'aaaaaaaa-1111', status: 'shipped' },
      { id: 'bbbbbbbb-2222', status: 'superseded' },
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
});

it('새로고침 뒤 이 주문의 무효·분할·되돌리기 기록을 상자 상태와 관계없이 보인다', () => {
  for (const [shipmentId, action] of [
    ['void-box', 'waybill_void'],
    ['split-box', 'split'],
    ['recall-box', 'recall'],
    ['other-box', 'split'],
  ] as const) {
    rememberPending({
      shipmentId,
      action,
      idempotencyKey: `${shipmentId}-key`,
      sentAt: Date.now(),
    });
  }

  mockShipments.mockReturnValue({
    data: [
      { id: 'void-box', status: 'draft' },
      { id: 'split-box', status: 'superseded' },
      { id: 'recall-box', status: 'draft' },
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.getByText('남은 waybill_void 요청')).toBeTruthy();
  expect(screen.getAllByText('남은 split 요청')).toHaveLength(1);
  expect(screen.getByText('남은 recall 요청')).toBeTruthy();
});

it('같은 상자 작업 패널을 열어도 옛 요청은 보이고 패널이 보내는 키만 숨긴다', () => {
  rememberPending({
    shipmentId: 'void-box',
    action: 'waybill_void',
    idempotencyKey: 'void-key',
    sentAt: Date.now(),
  });
  mockShipments.mockReturnValue({
    data: [{ id: 'void-box', status: 'draft' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  const { rerender } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );
  expect(screen.getByText('남은 waybill_void 요청')).toBeTruthy();

  rerender(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );
  expect(screen.getByText('남은 waybill_void 요청')).toBeTruthy();

  rerender(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
      activeFulfillmentPendingKey="void-key"
    />
  );
  expect(screen.queryByText('남은 waybill_void 요청')).toBeNull();
});

it('대체된 상자만 남아도 결과 확인 안내를 보인다', () => {
  rememberPending({
    shipmentId: 'retired-box',
    action: 'split',
    idempotencyKey: 'retired-key',
    sentAt: Date.now(),
  });
  mockShipments.mockReturnValue({
    data: [{ id: 'retired-box', status: 'superseded' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.getByText('남은 split 요청')).toBeTruthy();
});

it('정체 보드와 상자 조회 권한이 없는 화면에는 남은 요청을 보이지 않는다', () => {
  rememberPending({
    shipmentId: 'void-box',
    action: 'waybill_void',
    idempotencyKey: 'void-key',
    sentAt: Date.now(),
  });
  mockShipments.mockReturnValue({
    data: [{ id: 'void-box', status: 'draft' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  const { rerender } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
  expect(screen.queryByText('남은 waybill_void 요청')).toBeNull();

  mockPermissions = ['fulfillment.order.read'];
  rerender(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );
  expect(screen.queryByText('남은 waybill_void 요청')).toBeNull();
});

it('상자가 하나면 출고 작업을 그 상자로 지정해 CS 패널에 연다', async () => {
  const select = jest.fn();
  mockPermissions = [
    'fulfillment.order.read',
    'fulfillment.shipment.read',
    'fulfillment.warehouse.operate',
  ];
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={select}
    />
  );

  await userEvent.click(screen.getByRole('button', { name: '분할' }));
  expect(select).toHaveBeenCalledWith('split', 'ship-1', expect.anything());
});

it('이미 공급처에 맡긴 상자는 송장 정정·창고 복귀 창으로 이어진다', async () => {
  const select = jest.fn();
  mockDetail.mockImplementation((id: string) => ({
    data: {
      id,
      status: 'draft',
      supplierId: 'supplier-1',
      lines: [{ qty: 2 }],
      waybills: [],
      dispatchAttempts: [],
    },
    isPending: false,
    isError: false,
  }));
  mockPermissions = [
    'fulfillment.order.read',
    'fulfillment.shipment.read',
    'fulfillment.order.write',
  ];
  mockShipments.mockReturnValue({
    data: [{ id: 'supplier-box', status: 'draft', supplierId: 'supplier-1' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={select}
    />
  );

  await userEvent.click(
    screen.getByRole('button', { name: '송장 넣기·창고로 되돌리기' })
  );
  expect(select).toHaveBeenCalledWith(
    'direct_delivery',
    'supplier-box',
    expect.anything()
  );
  expect(screen.queryByRole('button', { name: '분할' })).toBeNull();
});

it('출고 쓰기 권한이 없으면 작업 사유와 상자 링크 복사 길을 보인다', () => {
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(
    screen.getByRole('button', { name: '분할' }).hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/필요한 권한: 창고 출고 작업/)).toBeTruthy();
  expect(
    screen.getByRole('button', { name: /상자 상세 링크 복사/ })
  ).toBeTruthy();
});

it('상자가 없으면 실행할 출고 작업이 없음을 말한다', () => {
  mockShipments.mockReturnValue({
    data: [],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.getByText('아직 상자가 없어요.')).toBeTruthy();
  expect(screen.queryByRole('button', { name: '분할' })).toBeNull();
});

it('상자 상세 판정으로 송장 없는 무효와 한 개뿐인 상품 분할을 숨긴다', () => {
  mockDetail.mockImplementation((id: string) => ({
    data: {
      id,
      status: 'draft',
      supplierId: null,
      lines: [{ qty: 1 }],
      waybills: [],
      dispatchAttempts: [],
    },
    isPending: false,
    isError: false,
  }));
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.queryByRole('button', { name: '분할' })).toBeNull();
  expect(screen.queryByRole('button', { name: '송장 무효' })).toBeNull();
});

it('권한 조회 중에는 출고 작업 권한 부족으로 안내하지 않는다', () => {
  mockPermissionStatus = 'loading';
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.getByText(/권한을 확인하는 중이에요/)).toBeTruthy();
  expect(screen.queryByText(/필요한 권한: 상자 묶음/)).toBeNull();
});

it('묶음과 재개방 권한이 모두 없으면 둘 다 안내한다', () => {
  mockDetail.mockImplementation((id: string) => ({
    data: {
      id,
      status: 'planned',
      supplierId: null,
      lines: [{ qty: 2 }],
      waybills: [],
      dispatchAttempts: [],
    },
    isPending: false,
    isError: false,
  }));
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'planned', supplierId: null }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );

  expect(screen.getByText(/필요한 권한: 상자 묶음, 출고 재개방/)).toBeTruthy();
});

it('출고주문과 상자로 바로 가는 링크를 보이고 쓰지 않는 상자는 뺀다', () => {
  const { container } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );

  expect(mockShipments).toHaveBeenCalledWith('fo-1', { enabled: true });
  expect(screen.getByText('출고완료')).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '출고주문 상세' }).getAttribute('href')
  ).toBe('/order/fulfillments/fo-1');
  const box = screen.getByRole('link', { name: /상자 aaaaaaaa · 출고 완료/ });
  expect(box.getAttribute('href')).toBe(
    '/order/fulfillments/fo-1?shipmentId=aaaaaaaa-1111'
  );
  expect(screen.queryByText(/bbbbbbbb/)).toBeNull();
  expect(
    container
      .querySelector('#cs-fulfillment-section')
      ?.classList.contains('scroll-mt-20')
  ).toBe(true);
});

it('상자 읽기 권한에서 Core 보류 표시만 보이고 권한이 없으면 상자와 함께 숨긴다', () => {
  mockCanRun = false;
  mockShipments.mockReturnValue({
    data: [
      {
        id: 'held-box',
        status: 'draft',
        supplierId: null,
        totalQty: 3,
        reservedQty: 1,
        allocationTier: 'normal',
        fulfillmentOrderIds: ['fo-1'],
        stockHold: {
          excluded: { reason: '내부 사유', at: null },
          shipHold: {
            reason: '고객 요청',
            at: null,
            until: '2099-03-01T15:00:00.000Z',
          },
        },
      },
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  const view = () => (
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
  const { rerender } = render(view());

  expect(mockShipments).toHaveBeenCalledWith('fo-1', { enabled: true });
  expect(screen.getByText('배정 제외')).toBeTruthy();
  expect(screen.getByText('발송 보류')).toBeTruthy();
  expect(screen.queryByText('내부 사유')).toBeNull();
  expect(screen.queryByText('고객 요청')).toBeNull();
  expect(screen.queryByText(/2099/)).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);

  mockPermissions = ['fulfillment.order.read'];
  rerender(view());

  expect(mockShipments).toHaveBeenLastCalledWith('fo-1', { enabled: false });
  expect(screen.queryByText('배정 제외')).toBeNull();
  expect(screen.queryByText('발송 보류')).toBeNull();
});

it('묶음 상자에서는 다른 출고주문의 사유를 현재 주문의 사유로 열지 않는다', () => {
  mockPermissions = [
    'fulfillment.order.read',
    'fulfillment.shipment.read',
    'fulfillment.hold_reason.read',
  ];
  mockShipments.mockReturnValue({
    data: [
      {
        id: 'merged-box',
        status: 'draft',
        supplierId: null,
        totalQty: 2,
        reservedQty: 0,
        allocationTier: 'hold',
        fulfillmentOrderIds: ['fo-1', 'fo-2'],
        stockHold: {
          excluded: { reason: null, at: null },
          shipHold: null,
        },
      },
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );

  expect(screen.getByText('배정 제외')).toBeTruthy();
  expect(screen.queryByRole('button', { name: /사유 보기/ })).toBeNull();
});

it('주문 이력 보기를 누르면 이 주문의 이력 창을 연다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
  expect(screen.queryByText(/이력 창/)).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '주문 이력 보기' }));

  expect(screen.getByText('이력 창 so-1 AY-1')).toBeTruthy();
});

it('출고주문이 없으면 없다고 보인다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={null}
    />
  );

  expect(screen.getByText('아직 출고주문이 없어요.')).toBeTruthy();
  expect(mockShipments).not.toHaveBeenCalled();
});

it('창고 상품이 없는 주문은 출고주문이 생길 것처럼 말하지 않는다', () => {
  mockPermissions = ['fulfillment.order.read', 'order.order.read'];
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={null}
      lineRouteCounts={{ warehouse: 0, outsourced: 1, digital: 1 }}
    />
  );

  expect(
    screen.getByText('창고에서 내보낼 상품이 없는 주문이에요.')
  ).toBeTruthy();
  expect(screen.queryByText('아직 출고주문이 없어요.')).toBeNull();
  expect(
    screen.getByText(/인쇄소가 고객에게 바로 보내요\. 진행은 아래/)
  ).toBeTruthy();
  expect(screen.getByText(/디지털 상품은 배송 없이/)).toBeTruthy();
});

it('인쇄 정보를 볼 권한이 없으면 인쇄 정보로 안내하지 않는다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={null}
      lineRouteCounts={{ warehouse: 0, outsourced: 1, digital: 0 }}
    />
  );

  expect(screen.getByText(/인쇄소가 고객에게 바로 보내요/)).toBeTruthy();
  expect(screen.queryByText(/진행은 아래/)).toBeNull();
});

it('창고 상품이 있는데 출고주문이 없으면 아직 없다고 보인다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={null}
      lineRouteCounts={{ warehouse: 1, outsourced: 0, digital: 0 }}
    />
  );

  expect(screen.getByText('아직 출고주문이 없어요.')).toBeTruthy();
  expect(screen.queryByRole('listitem')).toBeNull();
});

it('출고주문이 있어도 거기 들어가지 않는 인쇄 상품을 알린다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      lineRouteCounts={{ warehouse: 1, outsourced: 1, digital: 0 }}
    />
  );

  expect(screen.getByRole('link', { name: '출고주문 상세' })).toBeTruthy();
  expect(screen.getByText(/인쇄 상품은 출고주문에 들어가지 않고/)).toBeTruthy();
  expect(screen.queryByText(/디지털 상품/)).toBeNull();
});

it('출고주문을 싣지 않는 옛 응답이면 없다고 단정하지 않는다', () => {
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={undefined}
    />
  );

  expect(screen.queryByText('아직 출고주문이 없어요.')).toBeNull();
  expect(screen.getByRole('button', { name: '주문 이력 보기' })).toBeTruthy();
});

it('상자를 불러오지 못하면 다시 시도할 수 있다', () => {
  const refetch = jest.fn();
  mockShipments.mockReturnValue({
    data: undefined,
    isPending: false,
    isError: true,
    refetch,
  });
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
  expect(refetch).toHaveBeenCalled();
});

it('출고주문 권한이 없으면 링크 대신 이유를 보인다', () => {
  mockPermissions = [];
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );

  expect(screen.getByText('출고주문을 볼 권한이 없어요.')).toBeTruthy();
  expect(screen.queryByRole('link', { name: '출고주문 상세' })).toBeNull();
});

it('상자 권한이 없으면 상자를 조회하지 않는다', () => {
  mockPermissions = ['fulfillment.order.read'];
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );

  expect(mockShipments).toHaveBeenCalledWith('fo-1', { enabled: false });
  expect(screen.queryByRole('link', { name: /상자/ })).toBeNull();
});

it('주문상태는 결제 대기가 아니라 접수로 읽는다', () => {
  expect(salesOrderStatusLabel('pending')).toBe('접수');
  expect(salesOrderStatusLabel('cancelled')).toBe('취소');
  expect(salesOrderStatusLabel('새값')).toBe('새값');
  expect(salesOrderStatusLabel(undefined)).toBe('-');
});

it('권한을 확인하는 중이거나 확인하지 못하면 권한이 없다고 단정하지 않는다', () => {
  mockGateStatus = 'loading';
  const { rerender } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
  expect(screen.queryByText('출고주문을 볼 권한이 없어요.')).toBeNull();

  mockGateStatus = 'error';
  rerender(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
  expect(screen.queryByText('출고주문을 볼 권한이 없어요.')).toBeNull();
  expect(screen.getByText(/권한을 확인하지 못해/)).toBeTruthy();
});

const draft = (over: Record<string, unknown>) => ({
  id: 'cccccccc-3333',
  status: 'draft',
  supplierId: null,
  totalQty: 3,
  reservedQty: 1,
  allocationTier: 'normal',
  fulfillmentOrderIds: ['fo-1'],
  ...over,
});

function showBoxes(...boxes: Record<string, unknown>[]) {
  mockShipments.mockReturnValue({
    data: boxes,
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
    />
  );
}

it('상자가 없으면 보류를 비활성으로 두고 이유를 보인다', () => {
  mockPermissions.push('fulfillment.order.hold');
  showBoxes();

  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/보류할 상자가 없어/)).toBeTruthy();
});

it('이미 나간 상자의 보류 단추를 끄고 이유를 보인다', () => {
  mockPermissions.push('fulfillment.order.hold');
  showBoxes(draft({ status: 'shipped' }));

  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen.getByText('이미 나간 상자라 보류·풀기를 할 수 없어요.')
  ).toBeTruthy();
});

it('상자 읽기·출고주문 읽기·보류 변경 권한이 있을 때만 상자별 창을 연다', () => {
  showBoxes(draft({}));
  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/필요한 권한: 출고 보류/)).toBeTruthy();
  expect(
    screen.queryByText(/보류 변경·출고주문 읽기·상자 읽기 권한/)
  ).toBeNull();
});

it('새 판정이 막은 보류 이유는 옛 권한 문구와 중복하지 않는다', () => {
  showBoxes(draft({}));

  expect(screen.getAllByText(/필요한 권한: 출고 보류/)).toHaveLength(1);
  expect(
    screen.queryByText(/보류 변경·출고주문 읽기·상자 읽기 권한/)
  ).toBeNull();
});

it('날짜-주문번호를 보여 주는 화면에서도 보류 범위에는 판매주문 ID를 넘긴다', () => {
  mockPermissions.push('fulfillment.order.hold');
  mockShipments.mockReturnValue({
    data: [draft({})],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="20260910-3900"
      fulfillmentOrder={fo}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  expect(screen.getByRole('dialog').textContent).toContain('판매주문 so-1');
});

it('보류 창의 접수 요청을 현재 주문 화면으로 전달한다', () => {
  mockPermissions.push('fulfillment.order.hold');
  mockShipments.mockReturnValue({
    data: [draft({})],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  const onStartIntake = jest.fn();
  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onStartIntake={onStartIntake}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  fireEvent.click(screen.getByRole('button', { name: '접수 연결 검사' }));
  expect(onStartIntake).toHaveBeenCalledWith('standard');
});

it.each(['error', 'loading'])(
  '보류 성공 뒤 상자 목록이 %s 상태로 바뀌어도 성공 안내와 접수 단추를 남긴다',
  async (state) => {
    mockPermissions.push('fulfillment.order.hold');
    const refetch = jest
      .fn()
      .mockRejectedValueOnce(new Error('목록 재조회 실패'))
      .mockResolvedValue(undefined);
    mockInvalidateQueries.mockImplementation(() =>
      refetch({ throwOnError: true })
    );
    mockShipments.mockReturnValue({
      data: [draft({})],
      isPending: false,
      isError: false,
      refetch,
    });
    const onStartIntake = jest.fn();
    const view = () => (
      <OrderFulfillmentSection
        orderId="so-1"
        orderNo="AY-1"
        fulfillmentOrder={fo}
        onStartIntake={onStartIntake}
      />
    );
    const { rerender } = render(view());

    fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
    fireEvent.click(screen.getByRole('button', { name: '저장 뒤 재조회' }));
    await waitFor(() =>
      expect(refetch).toHaveBeenCalledWith({ throwOnError: true })
    );
    await screen.findByText(
      /변경은 저장됐지만 상자 목록을 다시 불러오지 못했어요/
    );

    mockShipments.mockReturnValue({
      data: undefined,
      isPending: state === 'loading',
      isError: state === 'error',
      refetch,
    });
    rerender(view());

    expect(screen.getByRole('dialog')).toBeTruthy();
    expect(
      screen.getByText(/변경은 저장됐지만 상자 목록을 다시 불러오지 못했어요/)
    ).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'CS 건도 접수' }));
    expect(onStartIntake).toHaveBeenCalledWith('standard');

    fireEvent.click(screen.getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(
      screen.getByText(
        state === 'error' ? '상자를 불러오지 못했어요.' : '상자를 불러오는 중…'
      )
    ).toBeTruthy();
    if (state === 'error') {
      fireEvent.click(screen.getByRole('button', { name: '다시 시도' }));
      expect(refetch).toHaveBeenCalledTimes(2);
    }
  }
);

it('다른 주문을 열면 이전 주문의 보류 창이 따라오지 않고 돌아와도 다시 열리지 않는다', () => {
  mockPermissions.push('fulfillment.order.hold');
  mockShipments.mockImplementation((foId: string) => ({
    data: [
      draft({
        id: foId === 'fo-1' ? 'box-a' : 'box-b',
        fulfillmentOrderIds: [foId],
      }),
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }));

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  expect(screen.getByRole('dialog').textContent).toContain(
    'so-a 주문번호 AY-A 상자 box-a'
  );

  rerender(view('so-b', 'AY-B', 'fo-2'));
  expect(screen.queryByRole('dialog')).toBeNull();

  rerender(view('so-a', 'AY-A', 'fo-1'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('보류 입력과 전송 중 상태를 상위 주문 전환 가드에 알린다', async () => {
  mockPermissions.push('fulfillment.order.hold');
  mockShipments.mockReturnValue({
    data: [draft({ id: 'box-a', fulfillmentOrderIds: ['fo-1'] })],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  const onDialogStateChange = jest.fn();

  render(
    <OrderFulfillmentSection
      orderId="so-a"
      orderNo="AY-A"
      fulfillmentOrder={{ id: 'fo-1', status: 'shipped' }}
      onDialogStateChange={onDialogStateChange}
    />
  );
  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  await waitFor(() =>
    expect(onDialogStateChange).toHaveBeenCalledWith({
      labels: ['보류 사유'],
      unsettled: false,
    })
  );

  fireEvent.click(screen.getByRole('button', { name: '전송 중 검사' }));
  await waitFor(() =>
    expect(onDialogStateChange).toHaveBeenCalledWith({
      labels: ['보류 사유'],
      unsettled: true,
    })
  );
});

it('보류 요청 중 주문을 바꾸면 원래 주문과 상자를 남기고 접수 연결은 숨긴다', () => {
  mockPermissions.push('fulfillment.order.hold');
  mockShipments.mockImplementation((foId: string) => ({
    data: [
      draft({
        id: foId === 'fo-1' ? 'box-a' : 'box-b',
        fulfillmentOrderIds: [foId],
      }),
    ],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }));

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
      onStartIntake={jest.fn()}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  fireEvent.change(screen.getByRole('textbox', { name: '보류 메모 검사' }), {
    target: { value: '작성 중' },
  });
  rerender(view('so-a', 'AY-A', 'fo-1'));
  expect(
    screen.getByRole<HTMLInputElement>('textbox', {
      name: '보류 메모 검사',
    }).value
  ).toBe('작성 중');
  fireEvent.click(screen.getByRole('button', { name: '전송 중 검사' }));

  rerender(view('so-b', 'AY-B', 'fo-2'));
  expect(screen.getByRole('dialog').textContent).toContain(
    'so-a 주문번호 AY-A 상자 box-a'
  );
  expect(
    screen.getByRole<HTMLInputElement>('textbox', {
      name: '보류 메모 검사',
    }).value
  ).toBe('작성 중');
  expect(screen.queryByRole('button', { name: '접수 연결 검사' })).toBeNull();

  fireEvent.click(screen.getByRole('button', { name: '결과 확인 검사' }));
  expect(screen.getByRole('dialog').textContent).toContain(
    'so-a 주문번호 AY-A 상자 box-a'
  );
});

it('결과 불명 보류 창을 다른 주문에서 닫으면 원래 출고주문의 상자 목록을 무효화한다', async () => {
  mockPermissions.push('fulfillment.order.hold');
  const refetch = jest.fn();
  mockShipments.mockImplementation((foId: string) => ({
    data: [draft({ id: foId === 'fo-1' ? 'box-a' : 'box-b' })],
    isPending: false,
    isError: false,
    refetch,
  }));

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  fireEvent.click(screen.getByRole('button', { name: '보류하기·풀기' }));
  fireEvent.click(screen.getByRole('button', { name: '전송 중 검사' }));
  rerender(view('so-b', 'AY-B', 'fo-2'));

  fireEvent.click(screen.getByRole('button', { name: '결과 확인 검사' }));
  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  await waitFor(() =>
    expect(mockInvalidateQueries).toHaveBeenCalledWith(
      {
        queryKey: ['fulfillments', 'fo-1', 'shipments'],
        exact: true,
      },
      { throwOnError: true }
    )
  );
  expect(refetch).not.toHaveBeenCalled();
});

const holdScope = {
  fulfillmentOrderCount: 1,
  boxCount: 1,
  otherOrderNos: [],
  activeHoldCount: 0,
  holds: [{ id: 'fo-1', holdUntil: null }],
  hasUnshipped: true,
  hasProgressed: false,
  allDraft: true,
  blockReason: null,
};

it('실제 보류 요청 중 다른 주문을 열면 원래 목록만 무효화하고 현재 목록은 다시 읽지 않는다', async () => {
  mockUseRealHoldDialog = true;
  mockUseActualShipmentQuery = true;
  mockPermissions.push('fulfillment.order.hold');
  mockReadHoldScope.mockResolvedValue(holdScope);
  mockFetchShipments.mockImplementation((foId: string) =>
    Promise.resolve([
      draft({
        id: foId === 'fo-1' ? 'box-a' : 'box-b',
        fulfillmentOrderIds: [foId],
      }),
    ])
  );
  let finishHold:
    | ((value: { shipmentId: string; holdUntil: null }) => void)
    | undefined;
  mockHoldCommand.mockReturnValue(
    new Promise((resolve) => {
      finishHold = resolve;
    })
  );
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'hold-key-a',
  });
  const queryClient = new QueryClient();
  const view = (orderId: string, orderNo: string, foId: string) => (
    <QueryClientProvider client={queryClient}>
      <OrderFulfillmentSection
        orderId={orderId}
        orderNo={orderNo}
        fulfillmentOrder={{ id: foId, status: 'shipped' }}
      />
    </QueryClientProvider>
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  fireEvent.click(await screen.findByRole('button', { name: '보류하기·풀기' }));
  fireEvent.click(await screen.findByRole('button', { name: '보류하기' }));
  await waitFor(() => expect(mockHoldCommand).toHaveBeenCalledTimes(1));

  rerender(view('so-b', 'AY-B', 'fo-2'));
  await waitFor(() => expect(mockFetchShipments).toHaveBeenCalledWith('fo-2'));

  finishHold?.({ shipmentId: 'box-a', holdUntil: null });
  await screen.findByText('보류했어요.');
  await waitFor(() =>
    expect(
      queryClient.getQueryState(orderQueryKeys.fulfillmentShipments('fo-1'))
        ?.isInvalidated
    ).toBe(true)
  );
  expect(
    mockFetchShipments.mock.calls.filter(([foId]) => foId === 'fo-2')
  ).toHaveLength(1);
  expect(screen.queryByText(/상자 목록을 다시 불러오지 못했어요/)).toBeNull();
});

it('실제 보류 성공 뒤 현재 주문의 상자 목록 재조회가 실패하면 안내를 남긴다', async () => {
  mockUseRealHoldDialog = true;
  mockUseActualShipmentQuery = true;
  mockPermissions.push('fulfillment.order.hold');
  mockReadHoldScope.mockResolvedValue(holdScope);
  mockFetchShipments
    .mockResolvedValueOnce([
      draft({ id: 'box-a', fulfillmentOrderIds: ['fo-1'] }),
    ])
    .mockRejectedValueOnce(new Error('목록 재조회 실패'));
  mockHoldCommand.mockResolvedValue({ shipmentId: 'box-a', holdUntil: null });
  const queryClient = new QueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <OrderFulfillmentSection
        orderId="so-a"
        orderNo="AY-A"
        fulfillmentOrder={{ id: 'fo-1', status: 'shipped' }}
      />
    </QueryClientProvider>
  );

  fireEvent.click(await screen.findByRole('button', { name: '보류하기·풀기' }));
  fireEvent.click(await screen.findByRole('button', { name: '보류하기' }));

  expect(
    await screen.findByText(
      /변경은 저장됐지만 상자 목록을 다시 불러오지 못했어요/
    )
  ).toBeTruthy();
  expect(mockFetchShipments).toHaveBeenCalledTimes(2);
});

const tierMenu = () => screen.queryByRole('button', { name: /순위 바꾸기/ });

it.each([
  ['재고가 모자란 준비 전 상자', draft({}), true],
  [
    '재고를 다 잡은 준비 전 상자 — 다 채워져도 내릴 수 있다',
    draft({ reservedQty: 3 }),
    true,
  ],
  [
    '묶음 상자 — 대상은 이 출고주문',
    draft({ fulfillmentOrderIds: ['fo-1', 'fo-9'] }),
    true,
  ],
  ['입점사 상자', draft({ supplierId: 'sup' }), false],
  ['계획을 확정한 상자', draft({ status: 'planned' }), false],
])('%s', (_name, box, shown) => {
  showBoxes(box);

  expect(tierMenu() !== null).toBe(shown);
});

it('고른 순위로 이 출고주문의 창을 연다', async () => {
  showBoxes(draft({ fulfillmentOrderIds: ['fo-1', 'fo-9'] }));

  await userEvent.click(tierMenu()!);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '후순위' }));
  expect(screen.getByRole('dialog').textContent).toBe('AY-1 fo-1 low 순위 창');
});

it('다른 주문을 열면 이전 출고주문의 순위 창이 따라오지 않고 돌아와도 다시 열리지 않는다', async () => {
  mockShipments.mockImplementation((foId: string) => ({
    data: [draft({ fulfillmentOrderIds: [foId] })],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }));

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  await userEvent.click(tierMenu()!);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '후순위' }));
  expect(screen.getByRole('dialog').textContent).toBe('AY-A fo-1 low 순위 창');

  rerender(view('so-b', 'AY-B', 'fo-2'));
  expect(screen.queryByRole('dialog')).toBeNull();

  rerender(view('so-a', 'AY-A', 'fo-1'));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it('순위 요청 중 주문을 바꿔도 원래 출고주문 창을 결과 확인 뒤까지 남긴다', async () => {
  mockShipments.mockImplementation((foId: string) => ({
    data: [draft({ fulfillmentOrderIds: [foId] })],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }));

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  await userEvent.click(tierMenu()!);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '후순위' }));
  fireEvent.click(screen.getByRole('button', { name: '순위 전송 중 검사' }));

  rerender(view('so-b', 'AY-B', 'fo-2'));
  expect(screen.getByRole('dialog').textContent).toBe('AY-A fo-1 low 순위 창');

  fireEvent.click(screen.getByRole('button', { name: '순위 결과 확인 검사' }));
  expect(screen.getByRole('dialog').textContent).toBe('AY-A fo-1 low 순위 창');
});

it('실제 순위 창 전송 중 다른 주문을 열어도 완료 결과는 사용자가 닫을 때까지 남는다', async () => {
  mockUseRealTierDialog = true;
  mockShipments.mockImplementation((foId: string) => ({
    data: [draft({ fulfillmentOrderIds: [foId] })],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  }));
  mockTierPreview.mockReturnValue({
    data: {
      tier: 'priority',
      orderNos: [],
      token: 'token-a',
      from: 'normal',
      nothingToChange: false,
      gains: [],
      losses: [],
      unaffected: [],
      blocked: null,
    },
    isPending: false,
    isFetching: false,
    isError: false,
    error: null,
    refetch: jest.fn(),
  });
  let finishChange:
    | ((value: {
        changeId: string;
        changedItems: number;
        gains: [];
        losses: [];
      }) => void)
    | undefined;
  mockChangeTier.mockReturnValue(
    new Promise((resolve) => {
      finishChange = resolve;
    })
  );
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'key-a',
  });

  const view = (orderId: string, orderNo: string, foId: string) => (
    <OrderFulfillmentSection
      orderId={orderId}
      orderNo={orderNo}
      fulfillmentOrder={{ id: foId, status: 'shipped' }}
    />
  );
  const { rerender } = render(view('so-a', 'AY-A', 'fo-1'));

  await userEvent.click(tierMenu()!);
  await userEvent.click(screen.getByRole('menuitemradio', { name: '우선' }));
  fireEvent.click(
    screen.getByRole('radio', { name: '다음 입고 때 먼저 보내기로 함' })
  );
  fireEvent.click(screen.getByRole('button', { name: '우선으로 바꾸기' }));
  await waitFor(() => expect(mockChangeTier).toHaveBeenCalledTimes(1));

  rerender(view('so-b', 'AY-B', 'fo-2'));
  expect(screen.getByRole('dialog').textContent).toContain('AY-A');

  finishChange?.({
    changeId: 'change-a',
    changedItems: 1,
    gains: [],
    losses: [],
  });
  await waitFor(() =>
    expect(screen.getByRole('status').textContent).toContain(
      '순위를 우선으로 바꿨습니다'
    )
  );
  expect(screen.getByRole('dialog').textContent).toContain('AY-A');

  fireEvent.click(screen.getByRole('button', { name: '닫기' }));
  expect(screen.queryByRole('dialog')).toBeNull();
});

it.each(['error', 'loading'])(
  '상자 목록이 %s 상태가 되어도 열린 순위 창은 남긴다',
  async (state) => {
    mockShipments.mockReturnValue({
      data: [draft({})],
      isPending: false,
      isError: false,
      refetch: jest.fn(),
    });
    const view = () => (
      <OrderFulfillmentSection
        orderId="so-1"
        orderNo="AY-1"
        fulfillmentOrder={fo}
      />
    );
    const { rerender } = render(view());

    await userEvent.click(tierMenu()!);
    await userEvent.click(
      screen.getByRole('menuitemradio', { name: '후순위' })
    );

    mockShipments.mockReturnValue({
      data: undefined,
      isPending: state === 'loading',
      isError: state === 'error',
      refetch: jest.fn(),
    });
    rerender(view());

    expect(screen.getByRole('dialog').textContent).toBe(
      'AY-1 fo-1 low 순위 창'
    );
  }
);

it('순위를 바꿀 권한이 없으면 메뉴가 없다', () => {
  mockCanRun = false;
  showBoxes(draft({}));

  expect(tierMenu()).toBeNull();
});

it('보류한 상자는 «보류» 배지를, 재고를 내준 상자는 내준 기록을 보인다', () => {
  showBoxes(
    draft({
      allocationTier: 'hold',
      stockGiven: { at: '2026-01-05T03:04:00Z', orderNos: ['B-1'] },
    })
  );

  expect(screen.getByText('배정 보류')).toBeTruthy();
  expect(
    screen.getByText(/순위 변경으로 #B-1에 재고를 내줬습니다/)
  ).toBeTruthy();
});

it('목록 모양이면 카드 없이 다른 상세 섹션과 같은 제목과 표로 보인다', () => {
  const { container } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      variant="list"
    />
  );

  expect(screen.getByRole('heading', { name: '출고' }).tagName).toBe('H3');
  expect(
    screen.getByRole('link', { name: '출고주문 상세' }).getAttribute('href')
  ).toBe('/order/fulfillments/fo-1');
  expect(screen.getByRole('rowheader', { name: '출고주문' })).toBeTruthy();
  expect(screen.getByRole('rowheader', { name: '상자' })).toBeTruthy();
  expect(
    screen.getByRole('link', { name: /^aaaaaaaa · 출고 완료/ })
  ).toBeTruthy();
  expect(screen.getByRole('button', { name: '주문 이력 보기' })).toBeTruthy();
  expect(container.querySelector('.rounded-md')).toBeNull();
  expect(
    container
      .querySelector('#cs-fulfillment-section')
      ?.classList.contains('scroll-mt-20')
  ).toBe(true);
});

it('Core의 상자별 공급처 보류 거절을 그 상자 단추에 표시한다', () => {
  mockPermissions = [
    'fulfillment.order.read',
    'fulfillment.shipment.read',
    'fulfillment.order.hold',
  ];
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-1', status: 'draft' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  const readiness: OrderActionReadinessView = {
    state: 'ready',
    data: {
      salesOrderId: 'so-1',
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
      shipHold: [
        {
          shipmentId: 'ship-1',
          state: 'blocked',
          reasonCode: 'SUPPLIER_BOX',
          requiredPermissions: [],
        },
      ],
    },
  };

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      readiness={readiness}
    />
  );

  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/공급처 상자/)).toBeTruthy();
});

it('살아 있는 새 상자의 판정이 빠지면 숨기지 않고 다시 확인을 안내한다', () => {
  mockPermissions = [
    'fulfillment.order.read',
    'fulfillment.shipment.read',
    'fulfillment.order.hold',
  ];
  mockShipments.mockReturnValue({
    data: [{ id: 'ship-new', status: 'draft' }],
    isPending: false,
    isError: false,
    refetch: jest.fn(),
  });
  const retry = jest.fn();
  const readiness: OrderActionReadinessView = {
    state: 'ready',
    data: {
      salesOrderId: 'so-1',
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
    },
  };

  render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      readiness={readiness}
      onReadinessChanged={retry}
    />
  );

  expect(
    screen
      .getByRole('button', { name: '보류하기·풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/작업 가능 여부를 확인하지 못했어요/)).toBeTruthy();
  fireEvent.click(
    screen.getByRole('button', { name: '작업 가능 여부 다시 확인' })
  );
  expect(retry).toHaveBeenCalledTimes(1);
});

it('CS 작업대에서만 살아 있는 상자의 부족 안내를 잇는다', () => {
  const { rerender } = render(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      onSelectFulfillment={jest.fn()}
    />
  );
  expect(screen.getByText('부족 안내 so-1 fo-1 aaaaaaaa-1111')).toBeTruthy();

  rerender(
    <OrderFulfillmentSection
      orderId="so-1"
      orderNo="AY-1"
      fulfillmentOrder={fo}
      variant="list"
    />
  );
  expect(screen.queryByText(/부족 안내/)).toBeNull();
});
