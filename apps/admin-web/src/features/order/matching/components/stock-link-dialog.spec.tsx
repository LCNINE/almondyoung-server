/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { OrderLineDto } from '@/lib/types/dto/matching';
import { StockLinkDialog, type StockLinkTarget } from './stock-link-dialog';

const mockSave = jest.fn();
const mockChangeStrategy = jest.fn();
const mockResolve = jest.fn();
const mockAssign = jest.fn();

jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('@/hooks/use-debounced', () => ({
  useDebounced: <T,>(value: T) => value,
}));
jest.mock('@/lib/services/inventory', () => ({
  useSkuSearch: (query: string) => ({
    data: query
      ? {
          items: [
            { id: 'sku-1', name: '젤 10ml', code: '8801' },
            { id: 'sku-2', name: '글루 안전캡', code: '8802' },
          ],
        }
      : undefined,
    isLoading: false,
  }),
}));
jest.mock('@/lib/services/matching', () => ({
  useChangeMatchingStrategy: () => ({
    mutateAsync: mockChangeStrategy,
    isPending: false,
  }),
  useResolveMatching: () => ({ mutateAsync: mockResolve, isPending: false }),
}));
jest.mock('@/lib/services/orders/line-composition', () => ({
  useAssignLineComposition: () => ({
    mutateAsync: mockAssign,
    isPending: false,
  }),
}));
jest.mock('../lib/use-save-sku-composition', () => ({
  MATCHING_STOCK_POLICY: {},
  useSaveSkuComposition: () => ({ save: mockSave, isPending: false }),
}));

const line = (over: Partial<OrderLineDto> = {}): OrderLineDto => ({
  id: 'g-1',
  variantId: 'v-1',
  productName: '젤 네일',
  quantity: 1,
  salesOrderId: '',
  channelOrderId: '',
  salesChannel: 'medusa',
  orderDate: '2026-12-01T00:00:00.000Z',
  matchedSkus: [],
  ...over,
});

const variantTarget = (over: Partial<OrderLineDto> = {}): StockLinkTarget => ({
  mode: 'variant',
  line: line(over),
  label: '자사몰 · 젤 네일 (옵션 없음)',
  searchSeed: '',
});

const lineTarget: StockLinkTarget = {
  mode: 'line',
  target: {
    salesOrderId: 'so-1',
    salesOrderLineId: 'line-1',
    productName: '젤 네일',
    quantity: 1,
    composition: [
      { skuId: 'sku-9', skuCode: '8809', skuName: '젤 20ml', qtyPerUnit: 1 },
    ],
  },
  label: '자사몰 · 젤 네일 (옵션 없음) · 주문 ORD-1',
  searchSeed: '',
};

const onClose = jest.fn();
const onSaved = jest.fn();

const open = (target: StockLinkTarget) =>
  render(
    <StockLinkDialog target={target} onClose={onClose} onSaved={onSaved} />
  );

const saveButton = () => screen.getByRole('button', { name: '저장' });

beforeEach(() => {
  jest.clearAllMocks();
});

it('상품 단위 창은 제목·대상·적용 범위를 보인다', () => {
  open(variantTarget({ matchingStatus: 'pending', matchingId: 'm-1' }));

  expect(screen.getByRole('dialog', { name: '재고 상품 연결' })).toBeTruthy();
  expect(screen.getByText('자사몰 · 젤 네일 (옵션 없음)')).toBeTruthy();
  expect(
    screen.getByText('이 상품이 들어간 모든 주문과 앞으로 들어올 주문에 적용')
  ).toBeTruthy();
});

it('연결이 없던 상품은 비어 있으면 저장할 수 없고, 추가하면 저장한다', async () => {
  open(variantTarget({ matchingStatus: 'pending', matchingId: 'm-1' }));

  expect(saveButton()).toHaveProperty('disabled', true);
  expect(
    screen.getByText(
      '재고 상품을 하나 이상 넣거나 재고 안 쓰는 상품을 고르세요'
    )
  ).toBeTruthy();

  await userEvent.type(screen.getByLabelText('재고 상품 검색'), '젤');
  await userEvent.click(screen.getByRole('button', { name: '젤 10ml 추가' }));

  expect(screen.queryByRole('button', { name: '젤 10ml 추가' })).toBeNull();
  expect(saveButton()).toHaveProperty('disabled', false);

  await userEvent.click(saveButton());

  expect(mockSave).toHaveBeenCalledWith(
    expect.objectContaining({ variantId: 'v-1' }),
    [{ skuId: 'sku-1', quantity: 1 }]
  );
  expect(onSaved).toHaveBeenCalledWith('v-1');
  expect(onClose).toHaveBeenCalled();
});

it('수량은 + - 로 바꾸고 1 아래로 내려가지 않으며, 빼기로 지운다', async () => {
  open(
    variantTarget({
      matchingId: 'm-1',
      matchingStatus: 'matched',
      matchingStrategy: 'variant',
      matchedSkus: [
        { skuId: 'sku-1', skuName: '젤 10ml', skuCode: '8801', quantity: 1 },
      ],
    })
  );

  const picked = screen.getByRole('list', { name: '나가는 재고 상품' });

  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 수량 늘리기' })
  );
  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 수량 늘리기' })
  );

  expect(within(picked).getByText('3')).toBeTruthy();

  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 수량 줄이기' })
  );
  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 수량 줄이기' })
  );
  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 수량 줄이기' })
  );

  expect(within(picked).getByText('1')).toBeTruthy();

  await userEvent.click(
    within(picked).getByRole('button', { name: '젤 10ml 빼기' })
  );

  expect(screen.queryByRole('list', { name: '나가는 재고 상품' })).toBeNull();
  expect(screen.getByText('위에서 재고 상품을 추가하세요')).toBeTruthy();
  expect(
    screen.getByText('비워서 저장하면 재고 연결 안 됨으로 돌아갑니다')
  ).toBeTruthy();

  await userEvent.click(saveButton());

  expect(mockSave).toHaveBeenCalledWith(expect.anything(), []);
  expect(onSaved).not.toHaveBeenCalled();
});

it('재고 안 쓰는 상품으로 바꾸면 검색을 숨기고 전략을 바꾼다', async () => {
  open(
    variantTarget({
      matchingId: 'm-1',
      matchingStatus: 'matched',
      matchingStrategy: 'variant',
      matchedSkus: [{ skuId: 'sku-1', skuName: '젤 10ml', quantity: 1 }],
    })
  );

  await userEvent.click(screen.getByLabelText(/재고 안 쓰는 상품/));

  expect(screen.queryByLabelText('재고 상품 검색')).toBeNull();

  await userEvent.click(saveButton());

  expect(mockChangeStrategy).toHaveBeenCalledWith({
    id: 'm-1',
    data: { strategy: 'void' },
  });
  expect(mockSave).not.toHaveBeenCalled();
});

it('매칭 행이 없으면 재고 안 쓰는 상품을 고를 수 없고 이유를 보인다', () => {
  open(variantTarget());

  expect(screen.getByLabelText(/재고 안 쓰는 상품/)).toHaveProperty(
    'disabled',
    true
  );
  expect(
    screen.getByText('재고 상품을 먼저 연결해야 고를 수 있습니다')
  ).toBeTruthy();
});

it('주문 단위 창은 그 주문 구성으로 시작하고 비우면 저장할 수 없다', async () => {
  open(lineTarget);

  expect(
    screen.getByRole('dialog', { name: '이 주문만 다르게 내보내기' })
  ).toBeTruthy();
  expect(
    screen.getByText('이 주문 한 건에만 적용. 위 상품 설정은 그대로')
  ).toBeTruthy();
  expect(screen.getByLabelText(/재고 안 쓰는 상품/)).toHaveProperty(
    'disabled',
    true
  );

  await userEvent.click(screen.getByRole('button', { name: '젤 20ml 빼기' }));

  expect(saveButton()).toHaveProperty('disabled', true);
  expect(
    screen.getByText('이 주문만 다르게 하려면 재고 상품을 하나 이상 넣으세요')
  ).toBeTruthy();
});

it('주문 단위 저장은 그 주문 라인에 구성을 지정한다', async () => {
  open(lineTarget);

  await userEvent.click(
    screen.getByRole('button', { name: '젤 20ml 수량 늘리기' })
  );
  await userEvent.click(saveButton());

  expect(mockAssign).toHaveBeenCalledWith({
    salesOrderId: 'so-1',
    salesOrderLineId: 'line-1',
    body: { items: [{ skuId: 'sku-9', qtyPerUnit: 2 }] },
  });
  expect(onClose).toHaveBeenCalled();
});
