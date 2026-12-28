/** @jest-environment jsdom */

import { render, screen } from '@testing-library/react';
import type { ProgressItem } from '@/lib/api/domains/orders/order-progress.shape';

jest.mock('@/components/auth/can', () => ({
  CanOpen: ({ children }: { children: React.ReactNode }) => children,
}));
jest.mock('@/features/main/read-gate', () => ({
  useReadGate: () => ({ enabled: false, pending: false, failed: false }),
}));
jest.mock('@/lib/services/auth/queries', () => ({
  useMe: () => ({ data: { id: 'user-a' }, isError: false, refetch: jest.fn() }),
}));
jest.mock('@/lib/services/orders/order-cs', () => ({
  useCsSalesOrder: () => ({ data: undefined }),
  useOrderCsContext: () => ({ data: undefined }),
}));
jest.mock('@/features/cs/order-lookup/order-fulfillment-section', () => ({
  OrderFulfillmentSection: () => null,
}));
jest.mock('../components/shortage-cell', () => ({ ShortageCell: () => null }));
jest.mock('../components/shortage-split-action', () => ({
  ShortageSplitAction: () => null,
}));
jest.mock('./contact-log', () => ({
  ContactLog: () => null,
  ContactRecords: () => null,
  RetryLine: () => null,
}));
jest.mock('./memo-editor', () => ({ MemoEditor: () => null }));

import { emptyCsDraft } from './cs-drafts';
import { CsDetail } from './cs-detail';

const base: ProgressItem = {
  salesOrderId: 'so-1',
  orderNo: 'no-1',
  channelOrderId: 'c-1',
  salesChannel: 'medusa',
  customerName: '김하나',
  orderedAt: '2026-11-24T00:00:00Z',
  state: 'created',
  stageEnteredAt: '2026-11-24T00:00:00Z',
  stuck: false,
  settlement: null,
  walletIntentId: null,
  allocationTier: null,
  fulfillmentOrderId: null,
  shortage: null,
  cs: null,
};

beforeEach(() => {
  Object.defineProperty(globalThis.crypto, 'randomUUID', {
    configurable: true,
    value: () => 'id-1',
  });
});

const draw = (item: ProgressItem) =>
  render(
    <CsDetail
      stage="reserve"
      item={item}
      inList
      now={new Date('2026-11-25T00:00:00Z')}
      draft={emptyCsDraft()}
      setDraft={jest.fn()}
      onClose={jest.fn()}
    />
  );

it('출고주문이 있으면 상자 번호를 달아 출고주문 상세로 가는 링크를 낸다', () => {
  draw({
    ...base,
    fulfillmentOrderId: 'fo-1',
    shortage: {
      shipmentId: 'box 1',
      manifestVersion: 1,
      consolidated: false,
      splittable: true,
      skuKinds: 1,
      shortSkuKinds: 1,
      items: [],
    },
  });

  expect(
    screen.getByRole('link', { name: '출고주문 상세' }).getAttribute('href')
  ).toBe('/order/fulfillments/fo-1?shipmentId=box+1');
});

it('출고주문이 없으면 링크를 내지 않는다', () => {
  draw(base);

  expect(screen.queryByRole('link', { name: '출고주문 상세' })).toBeNull();
});
