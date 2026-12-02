/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { fireEvent, render, screen, within } from '@testing-library/react';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { InventoryMatchingDialog } from './InventoryMatchingDialog';

jest.mock('@/components/common', () => ({
  Button: ({
    children,
    ...props
  }: React.ButtonHTMLAttributes<HTMLButtonElement>) => (
    <button {...props}>{children}</button>
  ),
  FormField: () => null,
  FormInput: () => null,
  FormNumberInput: () => null,
  FormSelect: () => null,
  FormLayout: () => null,
}));

jest.mock('@/components/ui/dialog', () => ({
  Dialog: ({ children }: { children: React.ReactNode }) => <>{children}</>,
  DialogContent: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogHeader: ({ children }: { children: React.ReactNode }) => (
    <div>{children}</div>
  ),
  DialogTitle: ({ children }: { children: React.ReactNode }) => (
    <h2>{children}</h2>
  ),
}));

jest.mock(
  '../../../line-composition/components/sku-composition-picker',
  () => ({
    PickedSkuList: () => null,
    SkuSearchPanel: ({ query }: { query: string }) => (
      <div data-testid="sku-search-panel">{query}</div>
    ),
  })
);

jest.mock('./SearchDialog', () => ({ SearchDialog: () => null }));
jest.mock('@/lib/services/matching', () => ({
  useResolveMatching: () => ({ isPending: false }),
  useChangeMatchingStrategy: () => ({ isPending: false }),
}));
jest.mock('../../lib/use-save-sku-composition', () => ({
  useSaveSkuComposition: () => ({ isPending: false, save: jest.fn() }),
  MATCHING_STOCK_POLICY: {
    preStockSellable: true,
    alwaysSellableZeroStock: false,
  },
}));
jest.mock('@/lib/services/inventory', () => ({
  useSuppliers: () => ({ data: { data: [] } }),
  useHolders: () => ({ data: { data: [] } }),
  useHolderSearch: () => ({ data: { data: [] }, isLoading: false }),
  useDeliveryProfiles: () => ({ data: [], isLoading: false, isError: false }),
  useCreateSupplier: () => ({ mutateAsync: jest.fn() }),
  useCreateHolder: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('@/lib/services/products', () => ({
  useVariant: () => ({ data: undefined }),
  useMaster: () => ({ data: undefined }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => false }),
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const line: OrderLineDto = {
  id: 'line-1',
  variantId: 'variant-1',
  productName: '검색할 상품',
  quantity: 1,
  salesOrderId: 'order-1',
  channelOrderId: 'channel-1',
  salesChannel: '3pl',
  orderDate: '2026-12-01',
  matchingId: 'matching-1',
  matchedSkus: [],
};

it('수동 매칭의 SKU 검색은 유지하고 무동작 견본 버튼은 보이지 않는다', () => {
  render(<InventoryMatchingDialog isOpen onClose={jest.fn()} line={line} />);
  fireEvent.click(
    screen.getAllByRole('button', { name: '수동 SKU 구성 매칭' })[0]
  );

  expect(screen.getByText('재고상품 검색')).toBeTruthy();
  expect(screen.getByTestId('sku-search-panel').textContent).toBe(
    '검색할 상품'
  );
  expect(
    within(screen.getByText('판매 상품').nextElementSibling as HTMLElement).queryByRole('button')
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: '젤로젤로 필요오프 베이스젤' })
  ).toBeNull();
  expect(
    screen.queryByRole('button', { name: '젤로젤로 우드스틱' })
  ).toBeNull();
});
