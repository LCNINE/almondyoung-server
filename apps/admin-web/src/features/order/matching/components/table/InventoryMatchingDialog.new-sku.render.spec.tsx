/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { toast } from 'sonner';
import type { OrderLineDto } from '@/lib/types/dto/orders';
import { InventoryMatchingDialog } from './InventoryMatchingDialog';

const mockSave = jest.fn();
const mockBuild = jest.fn();
const mockGet = jest.fn();
let client: QueryClient;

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
jest.mock('@/lib/api/client', () => ({
  client: { get: (url: string) => mockGet(url) },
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
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  serve({ optionLabel: '레드, L' });
  mockBuild.mockReturnValue({ ok: true, links: [] });
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
});

afterEach(() => {
  jest.restoreAllMocks();
  client.clear();
});

function serve(option: { optionLabel?: string }) {
  const variant = {
    id: 'variant-1',
    variantName: '젤 컬러 변형',
    variantCode: 'V-1',
    masterId: 'm-1',
    masterName: '젤 컬러',
    isActive: true,
    thumbnail: null,
    ...option,
  };

  mockGet.mockImplementation(async (url: string) => {
    const { pathname, searchParams } = new URL(url, 'http://core');

    if (!pathname.endsWith('/variants/batch')) {
      throw Object.assign(new Error('Version ID or master ID is required'), {
        statusCode: 400,
      });
    }

    const ids = searchParams.get('ids')?.split(',') ?? [];

    return { data: [variant].filter(({ id }) => ids.includes(id)) };
  });
}

function mount() {
  render(
    <QueryClientProvider client={client}>
      <InventoryMatchingDialog isOpen onClose={jest.fn()} line={line} />
    </QueryClientProvider>
  );
}

async function save(error: unknown) {
  mockSave.mockRejectedValue(error);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: /저장/ }));
  });
}

it('새 재고 이름에 상품 이름과 옵션을 함께 채운다', async () => {
  mount();

  expect(await screen.findByDisplayValue('젤 컬러 [레드 / L]')).toBeTruthy();
});

it('옵션이 없으면 상품 이름만 채운다', async () => {
  serve({});
  mount();

  expect(await screen.findAllByDisplayValue('젤 컬러')).toHaveLength(2);
});

it('상품을 읽는 동안 쓴 이름은 덮지 않는다', async () => {
  mount();
  const [, option] = screen.getAllByDisplayValue('주문 상품명');
  fireEvent.change(option, { target: { value: '직접 쓴 이름' } });

  expect(await screen.findByDisplayValue('젤 컬러')).toBeTruthy();
  expect(screen.getByDisplayValue('직접 쓴 이름')).toBeTruthy();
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
