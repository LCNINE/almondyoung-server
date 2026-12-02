/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomError } from '@/lib/api/customError';
import { OrderInputWindow } from './index';

const VENDOR = '11111111-1111-4111-8111-111111111111';
const VARIANT = '22222222-2222-4222-8222-222222222222';
const mockCreate = jest.fn();

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/lib/api/domains', () => ({ orders: {} }));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => () => '',
}));
jest.mock('@/lib/services/orders', () => ({
  useCreateSalesOrder: () => ({ mutateAsync: mockCreate }),
  useChangeAllocationTier: () => ({ mutateAsync: jest.fn() }),
  useSplitShipment: () => ({ mutateAsync: jest.fn() }),
}));
jest.mock('@/lib/services/orders/order-inputs', () => ({
  useManualOrderVendors: () => ({
    data: [
      {
        id: '11111111-1111-4111-8111-111111111111',
        name: '예시거래처',
        isActive: true,
      },
      { id: 'off', name: '쉬는거래처', isActive: false },
    ],
  }),
}));
jest.mock('@/lib/services/products', () => ({ useVariantsBatch: jest.fn() }));
jest.mock('@/components/common/address-search-dialog', () => ({
  AddressSearchDialog: () => null,
}));
jest.mock('./customer-search-dialog', () => ({
  CustomerSearchDialog: () => null,
}));
jest.mock('./finish-added-order', () => ({
  findAddedOrderId: jest.fn(),
  finishAddedOrder: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('./product-picker', () => ({
  ProductPicker: ({ onPick }: { onPick: (picks: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPick([
          { variantId: VARIANT, name: '상품', optionText: '', price: 500 },
        ])
      }
    >
      고르기
    </button>
  ),
}));

beforeAll(() => {
  if (typeof globalThis.crypto.randomUUID !== 'function') {
    Object.defineProperty(globalThis.crypto, 'randomUUID', {
      value: randomUUID,
    });
  }
});

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({ id: 'so' });
});

async function fill() {
  const user = userEvent.setup();
  render(<OrderInputWindow />);

  for (const [label, value] of [
    ['수령자', '받는 분'],
    ['휴대폰', '010-0000-0000'],
    ['우편번호', '00000'],
    ['주소', '예시 주소'],
    ['주소2', '없음'],
    ['메모', '메모'],
  ]) {
    await user.type(screen.getByLabelText(label), value);
  }

  await user.click(screen.getAllByRole('button', { name: '상품검색' })[0]);
  await user.click(screen.getByRole('button', { name: '고르기' }));

  return user;
}

describe('개별주문입력 창', () => {
  it('빈 상품 칸 다섯 개와 쓰는 판매처만 보인다', () => {
    render(<OrderInputWindow />);

    expect(screen.getAllByRole('button', { name: '상품검색' })).toHaveLength(5);
    expect(screen.queryByRole('option', { name: '쉬는거래처' })).toBeNull();
  });

  it('판매처로 저장하고 정보유지후계속은 배송지를 남긴다', async () => {
    const user = await fill();

    await user.selectOptions(screen.getByLabelText('판매처'), VENDOR);
    await user.click(screen.getByRole('button', { name: '정보유지후계속' }));
    await screen.findByText(/그대로 두었습니다/);

    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      manualVendorId: VENDOR,
      memo: '메모',
      totalAmount: 500,
    });
    expect(screen.getByLabelText('수령자')).toHaveProperty('value', '받는 분');
    expect(screen.getByLabelText('1번 판매처상품명')).toHaveProperty(
      'value',
      ''
    );
  });

  it('사유는 판매처 없이 메모 앞에 적고 저장후계속은 모두 비운다', async () => {
    const user = await fill();

    await user.selectOptions(
      screen.getByLabelText('판매처'),
      screen.getByRole('option', { name: '※파손※' })
    );
    await user.click(screen.getByRole('button', { name: '저장후계속' }));
    await screen.findByText(/다음 주문을 입력해/);

    expect(mockCreate.mock.calls[0][0]).toMatchObject({ memo: '[파손] 메모' });
    expect(mockCreate.mock.calls[0][0].manualVendorId).toBeUndefined();
    expect(screen.getByLabelText('수령자')).toHaveProperty('value', '');
    expect(screen.getByLabelText('판매처')).toHaveProperty('value', '');
  });

  it('같은 주문번호가 먼저 들어와 있으면 한 건 문구로 모달을 띄운다', async () => {
    mockCreate.mockRejectedValueOnce(
      new CustomError({
        message: '이미 있음',
        statusCode: 409,
        response: {
          details: {
            manualOrderConflict: {
              orderNo: '1001',
              vendorName: '예시거래처',
              round: 2,
              createdBy: null,
              createdAt: new Date().toISOString(),
            },
          },
        },
      })
    );
    const user = await fill();

    await user.click(screen.getByRole('button', { name: '저장후계속' }));

    expect(await screen.findByText('이미 들어온 주문이 있어요')).toBeTruthy();
    expect(
      screen.getByText('이 주문은 다른 사람이 먼저 넣었어요.')
    ).toBeTruthy();
    expect(screen.getByText(/^예시거래처 · 2차 · \d{2}:\d{2}$/)).toBeTruthy();
  });
});
