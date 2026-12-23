/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { InventoryMatchingDialog } from './InventoryMatchingDialog';

const mockSave = jest.fn();
const mockBuild = jest.fn();
let mockOptionKey: Record<string, string>;

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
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
  () => ({ PickedSkuList: () => null, SkuSearchPanel: () => null })
);
jest.mock('./SearchDialog', () => ({ SearchDialog: () => null }));
jest.mock('@/lib/services/matching', () => ({
  useResolveMatching: () => ({ isPending: false }),
  useChangeMatchingStrategy: () => ({ isPending: false }),
}));
jest.mock('../../lib/build-matching-links', () => ({
  ...jest.requireActual('../../lib/build-matching-links'),
  buildMatchingLinks: (state: unknown) => mockBuild(state),
}));
jest.mock('../../lib/use-save-sku-composition', () => ({
  useSaveSkuComposition: () => ({ isPending: false, save: mockSave }),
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
  useVariant: () => ({
    data: { id: 'variant-1', masterId: 'm-1', optionKey: mockOptionKey },
  }),
  useMaster: () => ({ data: { id: 'm-1', name: '젤 컬러' } }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));

Object.defineProperty(globalThis.crypto, 'randomUUID', {
  configurable: true,
  value: randomUUID,
});

const line: OrderLineDto = {
  id: 'line-1',
  variantId: 'variant-1',
  productName: '주문 상품명',
  quantity: 1,
  salesOrderId: 'order-1',
  channelOrderId: 'channel-1',
  salesChannel: '3pl',
  orderDate: '2026-12-01',
  matchingId: 'matching-1',
  matchedSkus: [],
};

beforeEach(() => {
  jest.clearAllMocks();
  mockOptionKey = { 색상: '레드', 사이즈: 'L' };
  mockBuild.mockReturnValue({ ok: true, links: [] });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

function mount() {
  render(<InventoryMatchingDialog isOpen onClose={jest.fn()} line={line} />);
}

async function save(error: unknown) {
  mockSave.mockRejectedValue(error);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /저장/ }));
  });
}

it('새 재고 이름에 상품 이름과 옵션을 함께 채운다', () => {
  mount();

  expect(screen.getByDisplayValue('젤 컬러 [레드 / L]')).toBeTruthy();
});

it('옵션이 없으면 상품 이름만 채운다', () => {
  mockOptionKey = {};
  mount();

  expect(
    screen.getByPlaceholderText('상품명을 입력하세요').getAttribute('value')
  ).toBe('젤 컬러');
  expect(screen.getAllByDisplayValue('젤 컬러')).toHaveLength(2);
});

it('서버가 거절하면 서버의 이유를 보여 준다', async () => {
  const message = '이미 같은 이름의 재고가 있어요: 젤 컬러 [레드 / L]';
  mount();
  await save(
    Object.assign(new Error(message), {
      statusCode: 409,
      response: { code: 'SKU_NAME_TAKEN', message },
    })
  );

  expect(toast.error).toHaveBeenCalledWith(message);
});

it('서버에 닿지 못했으면 원래 안내를 보여 준다', async () => {
  mount();
  await save(new Error('Network Error'));

  expect(toast.error).toHaveBeenCalledWith(
    '상품등록/매칭 저장에 실패했습니다. 다시 시도해주세요.'
  );
});
