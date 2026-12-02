/** @jest-environment jsdom */
import { TextDecoder, TextEncoder } from 'node:util';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { CustomError } from '@/lib/api/customError';
import OrderUploadTemplate from './index';

const VENDOR = '11111111-1111-4111-8111-111111111111';
const OTHER = '33333333-3333-4333-8333-333333333333';
const VARIANT = '22222222-2222-4222-8222-222222222222';

const mockCreate = jest.fn();
const mockBatch = jest.fn();
const mockSaveMatches = jest.fn();
const mapping = {
  headerRow: 1,
  columns: {
    orderNo: 'A',
    recipientName: 'B',
    recipientPhone: 'C',
    postalCode: 'D',
    roadAddress: 'E',
    productName: 'F',
    quantity: 'G',
    amount: 'H',
  },
};
const vendors = {
  data: [
    { id: VENDOR, name: '예시거래처', isActive: true, columnMapping: mapping },
    { id: OTHER, name: '다른거래처', isActive: true, columnMapping: null },
  ],
  isSuccess: true,
};
const mockVendors = () => vendors;
const matches = {
  isSuccess: true,
  data: [{ sourceName: '예시A', sourceOption: '', variantId: VARIANT }],
};
const mockMatches = () => matches;
const variants = new Map([
  [VARIANT, { id: VARIANT, masterName: '우리 상품', optionLabel: '블랙' }],
]);
const mockExisting = jest.fn();
const mockVariants = () => ({ data: variants });

jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true }),
}));
jest.mock('@/lib/services/orders', () => ({
  useCreateSalesOrder: () => ({ mutateAsync: mockCreate }),
}));
jest.mock('@/lib/services/orders/order-inputs', () => ({
  useManualOrderVendors: () => mockVendors(),
  useProductMatches: () => mockMatches(),
  useExistingOrderNos: () => mockExisting(),
  useCreateOrderInputBatch: () => ({ mutateAsync: mockBatch }),
  useSaveProductMatches: () => ({ mutateAsync: mockSaveMatches }),
  useSaveOrderColumnMapping: () => undefined,
  useRefreshOrderInputs: () => jest.fn(),
}));
jest.mock('@/lib/services/products', () => ({
  useVariantsBatch: () => mockVariants(),
}));
jest.mock('@/features/order/fulfillments/detail/operation-operator', () => ({
  useOperatorNames: () => (id: string | null) => (id === 'u1' ? '김담당' : ''),
}));
jest.mock('../column-mapping', () => ({ ColumnMappingDialog: () => null }));
jest.mock('../add-window/finish-added-order', () => ({
  findAddedOrderId: jest.fn().mockResolvedValue('so'),
}));
jest.mock('../add-window/product-picker', () => ({
  ProductPicker: ({ onPick }: { onPick: (picks: unknown[]) => void }) => (
    <button
      type="button"
      onClick={() =>
        onPick([
          { variantId: VARIANT, name: '우리 상품', optionText: '', price: 1 },
        ])
      }
    >
      고르기
    </button>
  ),
}));

const CSV = [
  '주문번호,수령자,휴대폰,우편번호,주소,상품명,수량,금액',
  'A-1,받는 분,010-0000-0000,01234,예시 주소,예시A,2,24000',
  'A-2,받는 분,010-0000-0000,01234,예시 주소,예시B,1,9000',
  'A-3,받는 분,010-0000-0000,,예시 주소,예시A,1,9000',
].join('\n');

const fileOf = (text: string, name = '발주서.csv') => {
  const file = new File([text], name);
  const bytes = new TextEncoder().encode(text);
  file.arrayBuffer = async () => new Uint8Array(bytes).buffer;

  return file;
};

beforeAll(() => {
  Object.assign(globalThis, { TextDecoder });
});

beforeEach(() => {
  mockCreate.mockReset().mockResolvedValue({ id: 'so' });
  mockBatch.mockReset().mockResolvedValue({ id: 'batch' });
  mockExisting.mockReset().mockReturnValue({ data: [], isSuccess: true });
  mockSaveMatches.mockReset().mockResolvedValue(undefined);
});

async function open() {
  const user = userEvent.setup();
  render(<OrderUploadTemplate initialVendorId={VENDOR} />);
  await user.upload(screen.getByLabelText('발주서 엑셀파일'), fileOf(CSV));
  await screen.findByText('저장할 수 있음', { selector: 'td' });

  return user;
}

describe('수동 주문 입력', () => {
  it('준비된 주문만 배치 하나로 저장하고 남은 주문을 알린다', async () => {
    const user = await open();

    expect(screen.getByText('상품 선택 필요', { selector: 'td' })).toBeTruthy();
    expect(screen.getByText('우편번호 없음')).toBeTruthy();

    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText('주문 1건을 저장했습니다.');

    expect(mockBatch).toHaveBeenCalledWith({
      vendorId: VENDOR,
      fileName: '발주서.csv',
      totalCount: 3,
    });
    expect(mockCreate).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[0][0]).toMatchObject({
      channelOrderId: 'A-1',
      manualVendorId: VENDOR,
      manualInputBatchId: 'batch',
      totalAmount: 24000,
    });
    expect(mockSaveMatches).not.toHaveBeenCalled();
    expect(screen.getByText(/저장 안 된 2건/)).toBeTruthy();
  });

  it('고른 상품을 다음 주문에도 적용하고 같은 차수로 이어 저장한다', async () => {
    const user = await open();

    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText('주문 1건을 저장했습니다.');
    await user.click(
      screen.getByRole('button', { name: '3행 우리 상품 선택' })
    );
    await user.click(screen.getByRole('button', { name: '고르기' }));
    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText('주문 2건을 저장했습니다.');

    expect(mockSaveMatches).toHaveBeenCalledWith({
      vendorId: VENDOR,
      items: [{ sourceName: '예시B', sourceOption: '', variantId: VARIANT }],
    });
    expect(mockBatch).toHaveBeenCalledTimes(1);
    expect(mockCreate.mock.calls[1][0].manualInputBatchId).toBe('batch');
  });

  it('응답을 못 받은 주문은 보낸 그대로 다시 보내고 저장된 것을 확인한다', async () => {
    const user = await open();

    mockCreate
      .mockRejectedValueOnce(
        new CustomError({ message: 'Network', statusCode: 500 })
      )
      .mockRejectedValueOnce(
        new CustomError({ message: '이미 있음', statusCode: 409 })
      );
    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText(/결과 미확인/);
    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText('주문 1건을 저장했습니다.');

    expect(mockCreate.mock.calls[1][0]).toEqual(mockCreate.mock.calls[0][0]);
    expect(mockBatch).toHaveBeenCalledTimes(1);
  });

  it('저장하다 겹친 주문은 누가 언제 몇 차로 넣었는지 모달로 모아 알린다', async () => {
    const user = await open();

    mockCreate.mockRejectedValueOnce(
      new CustomError({
        message: '이미 있음',
        statusCode: 409,
        response: {
          details: {
            manualOrderConflict: {
              orderNo: 'A-1',
              vendorName: '예시거래처',
              round: 3,
              createdBy: 'u1',
              createdAt: new Date().toISOString(),
            },
          },
        },
      })
    );
    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );

    expect(await screen.findByText('이미 들어온 주문이 있어요')).toBeTruthy();
    expect(
      screen.getByText('올린 1건 중 1건은 김담당님이 먼저 넣었어요.')
    ).toBeTruthy();
    expect(screen.getByText(/^예시거래처 · 3차 · \d{2}:\d{2}$/)).toBeTruthy();

    await user.click(screen.getAllByRole('button', { name: '확인' })[0]);

    await waitFor(() =>
      expect(screen.queryByText('이미 들어온 주문이 있어요')).toBeNull()
    );
  });

  it('이미 있는 주문은 저장 전에 알리고 보내지 않는다', async () => {
    mockExisting.mockReturnValue({ data: ['A-1', 'A-3'], isSuccess: true });
    render(<OrderUploadTemplate initialVendorId={VENDOR} />);
    await userEvent.upload(
      screen.getByLabelText('발주서 엑셀파일'),
      fileOf(CSV)
    );

    expect(await screen.findAllByText('이미 있는 주문 (건너뜀)')).toHaveLength(
      2
    );
    expect(screen.queryByText('우편번호 없음')).toBeNull();
    expect(
      screen
        .getByRole('button', { name: '저장할 수 있는 0건 저장' })
        .hasAttribute('disabled')
    ).toBe(true);
    expect(mockBatch).not.toHaveBeenCalled();
  });

  it('차수 건수에서 이미 있는 주문을 뺀다', async () => {
    mockExisting.mockReturnValue({ data: ['A-3'], isSuccess: true });
    const user = await open();

    await user.click(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    );
    await screen.findByText('주문 1건을 저장했습니다.');

    expect(mockBatch.mock.calls[0][0].totalCount).toBe(2);
  });

  it('이미 있는 주문인지 확인하기 전에는 저장할 수 없고 조회가 실패하면 저장할 수 있다', async () => {
    mockExisting.mockReturnValue({ isSuccess: false, isError: false });
    const view = render(<OrderUploadTemplate initialVendorId={VENDOR} />);
    await userEvent.upload(
      screen.getByLabelText('발주서 엑셀파일'),
      fileOf(CSV)
    );
    await screen.findByText('이미 있는 주문인지 확인 중');
    expect(
      screen.getByRole('button', { name: '저장할 수 있는 0건 저장' })
    ).toBeTruthy();

    mockExisting.mockReturnValue({ isSuccess: false, isError: true });
    view.rerender(<OrderUploadTemplate initialVendorId={VENDOR} />);
    expect(
      screen.getByText('이미 있는 주문을 확인하지 못했습니다.')
    ).toBeTruthy();
    expect(
      screen.getByRole('button', { name: '저장할 수 있는 1건 저장' })
    ).toBeTruthy();
  });

  it('판매처를 바꾸면 비우고 열 설정이 없는 판매처는 파일을 받지 않는다', async () => {
    const user = await open();

    await user.selectOptions(screen.getByLabelText('판매처'), OTHER);

    await waitFor(() => expect(screen.queryByText('우편번호 없음')).toBeNull());
    expect(screen.getByText('선택된 파일 없음')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('열 설정');
    expect(
      screen.getByRole('button', { name: '파일 선택' }).hasAttribute('disabled')
    ).toBe(true);
  });
});
