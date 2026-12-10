/** @jest-environment jsdom */

import { render, screen } from '@testing-library/react';
import type { ReserveShortageView } from '@/lib/api/domains/orders/order-progress.shape';
import { ShortageSplitAction } from './shortage-split-action';

let mockDenied = false;

jest.mock('@/components/auth/can', () => ({
  CanOpen: ({
    children,
    fallback,
  }: {
    children: React.ReactNode;
    fallback?: React.ReactNode;
  }) => (mockDenied ? (fallback ?? null) : children),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/lib/services/orders/mutations', () => ({
  useSplitUnreservedShipment: () => ({ mutate: jest.fn(), isPending: false }),
}));

const shortage = (
  patch: Partial<ReserveShortageView>
): ReserveShortageView => ({
  shipmentId: 'box 1',
  manifestVersion: 1,
  consolidated: false,
  splittable: true,
  skuKinds: 1,
  shortSkuKinds: 1,
  items: [],
  ...patch,
});

it('입고를 기다리는 줄은 입고 화면으로 가는 링크다', () => {
  render(<ShortageSplitAction shortage={shortage({ splittable: false })} />);

  expect(
    screen.getByRole('link', { name: '입고 대기 — 입고 보기' }).getAttribute('href')
  ).toBe('/inventory/inbound');
});

it('합포장 줄은 출고주문 상세로 가는 링크이고, 출고주문이 없으면 글자만 낸다', () => {
  const { unmount } = render(
    <ShortageSplitAction
      shortage={shortage({ consolidated: true })}
      fulfillmentOrderId="fo-1"
    />
  );

  expect(
    screen
      .getByRole('link', { name: '합포장 — 출고주문 상세에서' })
      .getAttribute('href')
  ).toBe('/order/fulfillments/fo-1?shipmentId=box+1');

  unmount();
  render(<ShortageSplitAction shortage={shortage({ consolidated: true })} />);

  expect(screen.queryByRole('link')).toBeNull();
  expect(screen.getByText('합포장 — 출고주문 상세에서')).toBeTruthy();
});

describe('화면 권한이 없을 때', () => {
  beforeEach(() => {
    mockDenied = true;
  });

  afterEach(() => {
    mockDenied = false;
  });

  it('입고 대기는 링크 없이 글자로 남는다', () => {
    render(<ShortageSplitAction shortage={shortage({ splittable: false })} />);

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('입고 대기')).toBeTruthy();
  });

  it('합포장은 링크 없이 글자로 남는다', () => {
    render(
      <ShortageSplitAction
        shortage={shortage({ consolidated: true })}
        fulfillmentOrderId="fo-1"
      />
    );

    expect(screen.queryByRole('link')).toBeNull();
    expect(screen.getByText('합포장 — 출고주문 상세에서')).toBeTruthy();
  });
});
