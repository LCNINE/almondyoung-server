/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { usePermissions } from '@/hooks/use-permission';
import { useReadGate } from '@/features/main/read-gate';
import { useFulfillmentShipments } from '@/lib/services/orders/queries';
import { useOrderWorkView } from '@/lib/services/orders/order-work-view';
import { OrderActionChoices } from './order-action-choices';
import { OrderStatusStrip } from './order-status-strip';
import type { OrderActionReadinessView } from './order-action-readiness.client';

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    children,
    href,
  }: {
    children: React.ReactNode;
    href: string;
  }) => <a href={href}>{children}</a>,
}));
jest.mock('@/hooks/use-permission', () => ({ usePermissions: jest.fn() }));
jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => <>{children}</>,
}));
jest.mock('@/features/main/read-gate', () => ({ useReadGate: jest.fn() }));
jest.mock('@/lib/services/orders/queries', () => ({
  useFulfillmentShipments: jest.fn(),
}));
jest.mock('@/lib/services/orders/order-work-view', () => ({
  useOrderWorkView: jest.fn(),
}));

const permissions = usePermissions as jest.Mock;
const readGate = useReadGate as jest.Mock;
const shipments = useFulfillmentShipments as jest.Mock;
const workView = useOrderWorkView as jest.Mock;

beforeEach(() => {
  permissions.mockReset();
  readGate.mockReset();
  shipments.mockReset();
  workView.mockReset();
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'order.order.edit',
      'order.order.cancel',
      'fulfillment.order.read',
      'fulfillment.shipment.read',
    ]),
  });
  readGate.mockReturnValue({ enabled: true, pending: false, failed: false });
  shipments.mockReturnValue({
    data: [{ status: 'draft' }],
    isError: false,
    isPending: false,
  });
  workView.mockReturnValue({
    works: new Map([
      [
        'test',
        {
          boxes: [
            {
              status: 'draft',
              shipHoldUntil: null,
              supplierBox: false,
              lines: [{ qty: 1, reservedQty: 1, allocationTier: null }],
              waybill: null,
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refreshing: false,
  });
});

it('닫힌 주문은 상품 취소를 막고 출고 작업은 상자별 단추로 안내한다', () => {
  render(
    <OrderActionChoices
      status="cancelled"
      hasLines
      returnHref="/cs/return-exchange"
    />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/이미 닫힌 주문입니다/)).toBeTruthy();
  expect(
    screen.getByRole('link', { name: '반품·교환 진행 내역' })
  ).toBeTruthy();
  expect(
    screen.getByText(/출고 구역에서 상자를 확인하고 해당 상자 옆 단추/)
  ).toBeTruthy();
  expect(
    screen.queryByRole('button', { name: '상자 나누기·합치기' })
  ).toBeNull();
  expect(
    screen
      .getByRole('button', { name: '배정에서 빼기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen
      .getByRole('button', { name: '잠깐 멈추기·보류 풀기' })
      .hasAttribute('disabled')
  ).toBe(false);
  expect(screen.getByRole('link', { name: '반품·교환 확인하기' })).toBeTruthy();
});

it('출고 작업은 상자별 단추에서 시작하고 보류 안내만 출고 구역으로 데려간다', () => {
  const target = document.createElement('div');
  const scrollIntoView = jest.fn();
  target.id = 'cs-fulfillment-section';
  target.scrollIntoView = scrollIntoView;
  document.body.appendChild(target);

  try {
    render(<OrderActionChoices status="confirmed" hasLines />);
    fireEvent.click(
      screen.getByRole('button', { name: '잠깐 멈추기·보류 풀기' })
    );
    expect(scrollIntoView).toHaveBeenCalledTimes(1);
    expect(scrollIntoView).toHaveBeenCalledWith({
      block: 'start',
      behavior: 'smooth',
    });
    expect(
      screen.getByText(/출고 구역에서 상자를 확인하고 해당 상자 옆 단추/)
    ).toBeTruthy();
  } finally {
    target.remove();
  }
});

it('네 주문 작업 단추는 스크롤 대신 한 작업 패널을 고른다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'order.order.edit',
      'order.order.cancel',
      'fulfillment.shipment.override_recipient',
      'order.matching.write',
      'order.claim.write',
    ]),
  });
  const select = jest.fn();
  const scroll = jest.fn();
  HTMLElement.prototype.scrollIntoView = scroll;

  render(<OrderActionChoices status="confirmed" hasLines onSelect={select} />);

  fireEvent.click(screen.getByRole('button', { name: '상품 취소하기' }));
  fireEvent.click(screen.getByRole('button', { name: '받는 분·주소 바꾸기' }));
  fireEvent.click(screen.getByRole('button', { name: '상품 바꾸기' }));
  fireEvent.click(screen.getByRole('button', { name: '보낼 것 더하기' }));

  expect(select).toHaveBeenNthCalledWith(
    1,
    'cancel',
    expect.any(HTMLButtonElement)
  );
  expect(select).toHaveBeenNthCalledWith(
    2,
    'recipient',
    expect.any(HTMLButtonElement)
  );
  expect(select).toHaveBeenNthCalledWith(
    3,
    'line_composition',
    expect.any(HTMLButtonElement)
  );
  expect(select).toHaveBeenNthCalledWith(
    4,
    'send_extra',
    expect.any(HTMLButtonElement)
  );
  expect(scroll).not.toHaveBeenCalled();
});

it('닫힌 작업의 결과 확인 필요 상태를 선택 영역에 남긴다', () => {
  render(
    <OrderActionChoices
      status="confirmed"
      hasLines
      pendingActions={['cancel', 'recipient']}
    />
  );

  expect(screen.getByText('취소 결과 확인 필요')).toBeTruthy();
  expect(screen.getByText('수령인 변경 결과 확인 필요')).toBeTruthy();
  expect(screen.queryByText('상품 변경 결과 확인 필요')).toBeNull();
});

it('출고주문 읽기 권한이 없으면 보류 안내가 꺼지고 필요한 권한을 보인다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set([
      'order.order.edit',
      'order.order.cancel',
      'fulfillment.shipment.read',
    ]),
  });
  render(<OrderActionChoices status="confirmed" hasLines />);

  expect(screen.getAllByText(/필요한 권한: 출고 현황 조회/)).toHaveLength(1);
  expect(
    screen
      .getByRole('button', { name: '잠깐 멈추기·보류 풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
});

it('상자 읽기 권한이 없으면 보류를 포함한 출고 카드가 꺼지고 정확한 권한을 보인다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['fulfillment.order.read']),
  });
  render(<OrderActionChoices status="confirmed" hasLines />);

  expect(
    screen
      .getByRole('button', { name: '잠깐 멈추기·보류 풀기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getAllByText(/필요한 권한: 출고 작업 조회/)).toHaveLength(1);
});

it('권한이 없으면 취소를 회색으로 두고 필요 권한과 갈 곳을 보인다', () => {
  permissions.mockReturnValue({
    status: 'ready',
    permissions: new Set(['order.order.edit']),
  });
  render(<OrderActionChoices status="confirmed" hasLines />);

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/필요한 권한: 주문 취소/)).toBeTruthy();
});

it('상자 조회 실패와 확인 불가 값을 구분하고 다시 불러오기를 제공한다', () => {
  const refresh = jest.fn();
  shipments.mockReturnValue({
    data: undefined,
    isError: true,
    isPending: false,
  });
  render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={Date.parse('2026-12-14T00:00:00Z')}
      stale
      refreshing={false}
      onRefresh={refresh}
    />
  );

  expect(screen.getByText(/최근 조회 실패/)).toBeTruthy();
  expect(screen.getByText(/조회 실패 · 아래 출고에서 다시 시도/)).toBeTruthy();
  expect(screen.getByText(/확인 불가 · 결제 화면에서 확인/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '다시 불러오기' }));
  expect(refresh).toHaveBeenCalledTimes(1);
});

it('Medusa 결제 조회 실패를 다른 채널의 확인 불가와 구분한다', () => {
  render(
    <OrderStatusStrip
      order={
        { id: 'test', status: 'confirmed', fulfillmentOrder: null } as never
      }
      paymentPending={false}
      paymentFailed
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );

  expect(screen.getByText('조회 실패 · 결제 화면에서 다시 확인')).toBeTruthy();
});

it('상자 조회 권한이 없을 때 상태 줄에 정확한 권한을 보인다', () => {
  readGate.mockReturnValue({ enabled: false, pending: false, failed: false });

  render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );

  expect(screen.getByText('권한 필요: 출고 작업 조회')).toBeTruthy();
});

it('취소되거나 대체된 상자는 현재 상자 수에서 제외한다', () => {
  shipments.mockReturnValue({
    data: [
      { status: 'canceled' },
      { status: 'superseded' },
      { status: 'draft' },
    ],
    isError: false,
    isPending: false,
  });

  render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );

  expect(screen.getByText('1개 · 출고 상세에서 상태 확인')).toBeTruthy();
});

function renderStatusStrip() {
  return render(
    <OrderStatusStrip
      order={
        {
          id: 'test',
          status: 'confirmed',
          fulfillmentOrder: { id: 'fo', status: 'created' },
        } as never
      }
      paymentPending={false}
      paymentFailed={false}
      confirmedAt={0}
      stale={false}
      refreshing={false}
      onRefresh={jest.fn()}
    />
  );
}

it('현재 송장과 발송 보류를 살아 있는 상자별로 세고 공급처 송장을 따로 안내한다', () => {
  workView.mockReturnValue({
    works: new Map([
      [
        'test',
        {
          boxes: [
            {
              status: 'draft',
              shipHoldUntil: '9999-12-31T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 3, reservedQty: 3, allocationTier: 'normal' }],
              waybill: { trackingNo: 'hidden-number', status: 'registered' },
            },
            {
              status: 'planned',
              shipHoldUntil: '2000-01-01T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 2, reservedQty: 0, allocationTier: 'hold' }],
              waybill: null,
            },
            {
              status: 'planned',
              shipHoldUntil: null,
              supplierBox: true,
              lines: [{ qty: 4, reservedQty: 0, allocationTier: null }],
              waybill: null,
            },
            {
              status: 'canceled',
              shipHoldUntil: '9999-12-31T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 9, reservedQty: 9, allocationTier: null }],
              waybill: { trackingNo: 'old-number', status: 'used' },
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refreshing: false,
  });

  renderStatusStrip();

  expect(
    screen.getByText('재고 3/5 · 할당제외 2개 · 발송 보류 1/3상자')
  ).toBeTruthy();
  expect(
    screen.getByText(
      '현재 송장번호 1/3상자 · 현재 번호 없음 1 · 공급처 송장 확인 1'
    )
  ).toBeTruthy();
  expect(screen.queryByText(/hidden-number|old-number/)).toBeNull();
});

it('나간 상자는 발송 보류 대상에서 빼고 현재 송장 수에는 남긴다', () => {
  workView.mockReturnValue({
    works: new Map([
      [
        'test',
        {
          boxes: [
            {
              status: 'shipped',
              shipHoldUntil: '9999-12-31T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 1, reservedQty: 1, allocationTier: null }],
              waybill: { trackingNo: 'shipped-number', status: 'used' },
            },
            {
              status: 'draft',
              shipHoldUntil: '9999-12-31T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 1, reservedQty: 1, allocationTier: null }],
              waybill: null,
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refreshing: false,
  });

  const first = renderStatusStrip();

  expect(screen.getByText('재고 1/1 · 발송 보류 1/1상자')).toBeTruthy();
  expect(
    screen.getByText('현재 송장번호 1/2상자 · 현재 번호 없음 1')
  ).toBeTruthy();
  first.unmount();

  workView.mockReturnValue({
    works: new Map([
      [
        'test',
        {
          boxes: [
            {
              status: 'delivered',
              shipHoldUntil: '9999-12-31T00:00:00.000Z',
              supplierBox: false,
              lines: [{ qty: 1, reservedQty: 1, allocationTier: null }],
              waybill: { trackingNo: 'delivered-number', status: 'used' },
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refreshing: false,
  });

  renderStatusStrip();

  expect(screen.getByText('나갈 상자 없음')).toBeTruthy();
  expect(screen.getByText('현재 송장번호 1/1상자')).toBeTruthy();
});

it('송장 발급 중과 상자 0개를 구분한다', () => {
  workView.mockReturnValue({
    works: new Map([
      [
        'test',
        {
          boxes: [
            {
              status: 'draft',
              shipHoldUntil: null,
              supplierBox: false,
              lines: [{ qty: 1, reservedQty: 1, allocationTier: null }],
              waybill: { trackingNo: null, status: 'pending' },
            },
          ],
        },
      ],
    ]),
    ready: true,
    failed: false,
    refreshing: false,
  });
  const first = renderStatusStrip();

  expect(
    screen.getByText('현재 송장번호 0/1상자 · 번호 미확인 1')
  ).toBeTruthy();
  first.unmount();

  workView.mockReturnValue({
    works: new Map([['test', { boxes: [] }]]),
    ready: true,
    failed: false,
    refreshing: false,
  });
  renderStatusStrip();

  expect(screen.getByText('현재 상자 0개')).toBeTruthy();
  expect(screen.getByText('현재 상자 0개 · 송장 대상 없음')).toBeTruthy();
});

it('work-view 권한 부족과 조회 실패를 0개로 표시하지 않는다', () => {
  readGate.mockImplementation((required: string[]) => ({
    enabled: required[0] !== 'order.order.read',
    pending: false,
    failed: false,
  }));
  const first = renderStatusStrip();

  expect(screen.getAllByText(/권한 필요: 주문 조회/)).toHaveLength(2);
  expect(workView).toHaveBeenCalledWith(['test'], { enabled: false });
  first.unmount();

  readGate.mockReturnValue({ enabled: true, pending: false, failed: false });
  workView.mockReturnValue({
    works: new Map(),
    ready: false,
    failed: true,
    refreshing: false,
  });
  renderStatusStrip();

  expect(
    screen.getAllByText(/조회 실패 · 아래 상자별 송장에서 다시 시도/)
  ).toHaveLength(2);
  expect(screen.queryByText('현재 상자 0개 · 송장 대상 없음')).toBeNull();
});

it('Core가 배송 완료 주문의 취소 수량 0을 판정하면 취소 단추를 회색으로 둔다', () => {
  const readiness: OrderActionReadinessView = {
    state: 'ready',
    data: {
      salesOrderId: 'order-id',
      checkedAt: '2026-12-22T00:00:00.000Z',
      actions: {
        cancel: {
          state: 'blocked',
          reasonCode: 'CANCEL_NO_QUANTITY',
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
    <OrderActionChoices status="delivered" hasLines readiness={readiness} />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByText(/반품·교환으로 진행/)).toBeTruthy();
});

it('Core가 숨긴 작업과 보류가 없다고 판정하면 시작 단추를 보이지 않는다', () => {
  const hidden = {
    state: 'hidden' as const,
    reasonCode: null,
    requiredPermissions: [],
  };
  const readiness: OrderActionReadinessView = {
    state: 'ready',
    data: {
      salesOrderId: 'order-id',
      checkedAt: '2026-12-22T00:00:00.000Z',
      actions: {
        cancel: hidden,
        recipient: hidden,
        line_composition: hidden,
        send_extra: hidden,
      },
      shipHold: [],
    },
  };

  render(
    <OrderActionChoices status="cancelled" hasLines readiness={readiness} />
  );

  expect(screen.queryByRole('button', { name: '상품 취소하기' })).toBeNull();
  expect(
    screen.queryByRole('button', { name: '잠깐 멈추기·보류 풀기' })
  ).toBeNull();
});

it('결과 확인이 필요한 네 작업은 막힌 판정에서도 복구 화면을 열고 완료 뒤 판정대로 돌아온다', () => {
  const hidden = {
    state: 'hidden' as const,
    reasonCode: null,
    requiredPermissions: [],
  };
  const readiness: OrderActionReadinessView = {
    state: 'ready',
    data: {
      salesOrderId: 'order-id',
      checkedAt: '2026-12-22T00:00:00.000Z',
      actions: {
        cancel: {
          state: 'blocked',
          reasonCode: 'CANCEL_NO_QUANTITY',
          requiredPermissions: [],
        },
        recipient: hidden,
        line_composition: hidden,
        send_extra: hidden,
      },
      shipHold: [],
    },
  };
  const onSelect = jest.fn();
  const pendingActions = [
    'cancel',
    'recipient',
    'line_composition',
    'send_extra',
  ] as const;
  const labels = [
    ['cancel', '상품 취소'],
    ['recipient', '받는 분·주소 변경'],
    ['line_composition', '상품 변경'],
    ['send_extra', '더 보내기'],
  ] as const;

  const view = render(
    <OrderActionChoices
      status="confirmed"
      hasLines
      readiness={readiness}
      pendingActions={pendingActions}
      onSelect={onSelect}
    />
  );

  for (const [action, label] of labels) {
    const button = screen.getByRole('button', {
      name: `${label} 결과 확인하기`,
    });
    expect(button.hasAttribute('disabled')).toBe(false);
    fireEvent.click(button);
    expect(onSelect).toHaveBeenLastCalledWith(action, button);
  }

  for (const unavailable of [
    { state: 'loading' as const },
    { state: 'error' as const, retry: jest.fn() },
  ]) {
    view.rerender(
      <OrderActionChoices
        status="confirmed"
        hasLines
        readiness={unavailable}
        pendingActions={pendingActions}
        onSelect={onSelect}
      />
    );

    for (const [, label] of labels) {
      expect(
        screen
          .getByRole('button', { name: `${label} 결과 확인하기` })
          .hasAttribute('disabled')
      ).toBe(false);
    }
  }

  view.rerender(
    <OrderActionChoices
      status="confirmed"
      hasLines
      readiness={readiness}
      pendingActions={[]}
      onSelect={onSelect}
    />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen.queryByRole('button', { name: '받는 분·주소 바꾸기' })
  ).toBeNull();
  expect(screen.queryByRole('button', { name: '상품 바꾸기' })).toBeNull();
  expect(screen.queryByRole('button', { name: '보낼 것 더하기' })).toBeNull();
});

it('판정 전에는 시작 단추를 잠그고 확인 중이라고 말한다', () => {
  render(
    <OrderActionChoices
      status="confirmed"
      hasLines
      readiness={{ state: 'loading' }}
    />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen.getAllByText(/작업 가능 여부를 확인하는 중/).length
  ).toBeGreaterThan(0);
});

it('판정 조회 실패는 권한 부족과 구분하고 같은 주문에서 다시 확인한다', () => {
  const retry = jest.fn();
  render(
    <OrderActionChoices
      status="confirmed"
      hasLines
      readiness={{ state: 'error', retry }}
    />
  );

  expect(
    screen
      .getByRole('button', { name: '상품 취소하기' })
      .hasAttribute('disabled')
  ).toBe(true);
  expect(
    screen.getAllByText(/작업 가능 여부를 확인하지 못했어요/).length
  ).toBeGreaterThan(0);
  fireEvent.click(
    screen.getByRole('button', { name: '작업 가능 여부 다시 확인' })
  );
  expect(retry).toHaveBeenCalledTimes(1);
});

describe('출고·배송 칸의 셀메이트 송장', () => {
  const view = (over: object) => ({
    works: new Map([['test', { boxes: [], uploadedWaybills: [] }]]),
    ready: true,
    failed: false,
    refreshing: false,
    ...over,
  });
  const uploaded = new Map([
    [
      'test',
      {
        boxes: [],
        uploadedWaybills: [{ trackingNo: 'A' }, { trackingNo: 'B' }],
      },
    ],
  ]);

  function phaseText(shipmentPhase?: string) {
    render(
      <OrderStatusStrip
        order={
          {
            id: 'test',
            status: 'confirmed',
            shipmentPhase,
            fulfillmentOrder: { id: 'fo', status: 'created' },
          } as never
        }
        paymentPending={false}
        paymentFailed={false}
        confirmedAt={0}
        stale={false}
        refreshing={false}
        onRefresh={jest.fn()}
      />
    );

    return screen.getByText('출고·배송').nextElementSibling?.textContent;
  }

  it.each(['preparing', undefined])(
    '송장이 있으면 준비중 대신 나갔다고 적되 전부 나갔다고 하지 않는다 (%s)',
    (phase) => {
      workView.mockReturnValue(view({ works: uploaded }));

      expect(phaseText(phase)).toBe(
        '셀메이트로 나감 · 송장 2건 · 일부 상품만 나갔을 수 있음'
      );
    }
  );

  it.each([
    ['shipping', '배송중'],
    ['delivered', '배송완료'],
    ['external_shipped', '외부 출고'],
    ['cancelled', '취소'],
  ])('이미 정해진 단계는 송장이 있어도 그대로 둔다 (%s)', (phase, label) => {
    workView.mockReturnValue(view({ works: uploaded }));

    expect(phaseText(phase)).toBe(label);
  });

  it('송장이 없으면 준비중이다', () => {
    workView.mockReturnValue(view({}));

    expect(phaseText('preparing')).toBe('준비중');
  });

  it.each([
    [{ failed: true }, /^준비중 · 셀메이트 송장 조회 실패/],
    [{ ready: false }, /^준비중 · 셀메이트 송장 확인 중$/],
    [{ works: new Map() }, /^준비중 · 셀메이트 송장 현재 응답에서 확인 불가$/],
  ])('송장을 읽지 못했으면 준비중으로 단정하지 않는다', (over, expected) => {
    workView.mockReturnValue(view(over));

    expect(phaseText('preparing')).toMatch(expected);
  });
});
