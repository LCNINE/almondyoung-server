/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { toast } from 'sonner';
import { SkuFormDialog } from './index';

class NoopResizeObserver {
  observe() {}

  unobserve() {}

  disconnect() {}
}

globalThis.ResizeObserver = NoopResizeObserver;
Element.prototype.scrollIntoView = jest.fn();

const mockCreate = jest.fn();
const mockUpdate = jest.fn();

jest.mock('@/lib/services/inventory', () => ({
  useCreateSku: () => ({ mutateAsync: mockCreate, isPending: false }),
  useUpdateSku: () => ({ mutateAsync: mockUpdate, isPending: false }),
  useSkuGroups: () => ({
    data: [
      { id: 'g1', name: '속눈썹', code: 'LASH' },
      { id: 'g2', name: '반영구 색소', code: 'PMU' },
    ],
  }),
  useDeliveryProfiles: () => ({
    data: [{ id: 'dp1', name: '기본 택배' }],
    isLoading: false,
    isError: false,
  }),
  useSuppliers: () => ({
    data: {
      data: [
        {
          id: 'sup1',
          name: '직배 상사',
          purchaseSettings: { isDirectDelivery: true },
        },
      ],
    },
    isLoading: false,
    isError: false,
  }),
  useSku: () => ({ data: undefined }),
}));
jest.mock('sonner', () => ({
  toast: { success: jest.fn(), error: jest.fn() },
}));
jest.mock('../barcode-list-section', () => ({
  BarcodeListSection: () => null,
}));

function mount() {
  const onOpenChange = jest.fn();

  render(<SkuFormDialog open sku={null} onOpenChange={onOpenChange} />);

  return { onOpenChange };
}

function labelCell(name: string) {
  return screen.getByRole('rowheader', { name: new RegExp(`^${name}`) });
}

beforeEach(() => {
  jest.clearAllMocks();
  mockCreate.mockResolvedValue({});
});

it('생성 모드는 재고 상품 등록 제목에 빈 필수 칸 안내와 함께 등록 버튼이 꺼져 있다', () => {
  mount();

  expect(screen.getByRole('heading', { name: '재고 상품 등록' })).toBeTruthy();
  expect(
    screen.getByRole('button', { name: '등록' }).hasAttribute('disabled')
  ).toBe(true);
  expect(screen.getByRole('status').textContent).toBe(
    '상품명과 배송 프로필을 넣어 주세요'
  );
});

it('필수 칸을 채우면 등록 버튼이 켜지고 고른 값으로 생성한다', async () => {
  const user = userEvent.setup();
  const { onOpenChange } = mount();

  await user.type(screen.getByLabelText(/^상품명/), '  J컬 래쉬 ');
  await user.click(screen.getByRole('combobox', { name: '그룹' }));
  await user.click(screen.getByRole('option', { name: /속눈썹/ }));
  await user.selectOptions(screen.getByLabelText(/^배송 프로필/), 'dp1');

  const submit = screen.getByRole('button', { name: '등록' });

  expect(submit.hasAttribute('disabled')).toBe(false);
  expect(screen.queryByRole('status')).toBeNull();

  await user.click(submit);

  expect(mockCreate).toHaveBeenCalledWith({
    name: 'J컬 래쉬',
    businessProductName: undefined,
    stockType: 'physical',
    skuGroupId: 'g1',
    deliveryProfileId: 'dp1',
  });
  expect(onOpenChange).toHaveBeenCalledWith(false);
});

it('직배를 고르면 직배 입점사 줄이 나오고 안내에 직배 입점사가 들어간다', async () => {
  const user = userEvent.setup();
  mount();

  expect(screen.queryByLabelText(/^직배 입점사/)).toBeNull();

  await user.click(screen.getByRole('radio', { name: '직배' }));

  expect(within(labelCell('직배 입점사')).getByText('*')).toBeTruthy();
  expect(screen.getByRole('status').textContent).toBe(
    '상품명과 직배 입점사를 넣어 주세요'
  );

  await user.type(screen.getByLabelText(/^상품명/), '직배 상품');
  await user.selectOptions(screen.getByLabelText(/^직배 입점사/), 'sup1');
  await user.click(screen.getByRole('button', { name: '등록' }));

  expect(mockCreate).toHaveBeenCalledWith(
    expect.objectContaining({
      stockType: 'drop_shipped',
      supplierIds: ['sup1'],
    })
  );
});

it('무제한이면 배송 프로필이 필수가 아니다', async () => {
  const user = userEvent.setup();
  mount();

  expect(within(labelCell('배송 프로필')).queryByText('*')).toBeTruthy();

  await user.click(screen.getByRole('radio', { name: '무제한' }));

  expect(within(labelCell('배송 프로필')).queryByText('*')).toBeNull();
  expect(screen.getByRole('status').textContent).toBe('상품명을 넣어 주세요');
});

it('그룹과 배송 프로필 옆에 만들기 화면으로 가는 새 탭 링크를 둔다', () => {
  mount();

  const groupLink = screen.getByRole('link', { name: '그룹 만들기' });
  const profileLink = screen.getByRole('link', { name: '배송 프로필 만들기' });

  expect(groupLink.getAttribute('href')).toBe('/inventory/sku-groups');
  expect(groupLink.getAttribute('target')).toBe('_blank');
  expect(profileLink.getAttribute('href')).toBe('/inventory/delivery-profiles');
});

it('그룹은 이름이나 코드로 검색해서 고른다', async () => {
  mount();

  await userEvent.click(screen.getByRole('combobox', { name: '그룹' }));
  await userEvent.type(
    screen.getByPlaceholderText('그룹 이름이나 코드'),
    'pmu'
  );

  expect(screen.queryByRole('option', { name: /속눈썹/ })).toBeNull();

  await userEvent.click(screen.getByRole('option', { name: /반영구 색소/ }));

  expect(screen.getByRole('combobox', { name: '그룹' }).textContent).toContain(
    '반영구 색소'
  );
});

it('같은 이름이 있어 거절되면 서버의 이유를 보여 주고 창을 닫지 않는다', async () => {
  const message = '이미 같은 이름의 재고가 있어요: 직배 상품';
  mockCreate.mockRejectedValue(
    Object.assign(new Error(message), {
      statusCode: 409,
      response: { code: 'SKU_NAME_TAKEN', message },
    })
  );
  const user = userEvent.setup();
  const { onOpenChange } = mount();
  await user.type(screen.getByLabelText(/^상품명/), '직배 상품');
  await user.selectOptions(screen.getByLabelText(/^배송 프로필/), 'dp1');
  await user.click(screen.getByRole('button', { name: '등록' }));

  expect(toast.error).toHaveBeenCalledWith(message);
  expect(onOpenChange).not.toHaveBeenCalled();
});
