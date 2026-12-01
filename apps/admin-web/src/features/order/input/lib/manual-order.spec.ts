import { CustomError } from '@/lib/api/customError';
import {
  buildManualOrder,
  describeSaveError,
  generateManualOrderNo,
  type ManualOrderInput,
} from './manual-order';

const V1 = '11111111-1111-4111-8111-111111111111';
const V2 = '22222222-2222-4222-8222-222222222222';
const CUSTOMER = '33333333-3333-4333-8333-333333333333';

const input = (
  overrides: Partial<ManualOrderInput> = {}
): ManualOrderInput => ({
  orderNo: ' SO-1 ',
  recipient: {
    name: '받는 분',
    phone: '010-0000-0000',
    postalCode: '00000',
    roadAddress: '도로명 1',
    detailAddress: '101호',
  },
  lines: [{ variantId: V1, label: '상품 A', quantity: 2, unitPrice: 1500 }],
  ...overrides,
});

describe('buildManualOrder', () => {
  it('builds the core create contract with the order number as the channel order id', () => {
    const result = buildManualOrder(
      input({
        customerId: CUSTOMER,
        buyer: { name: '주문자', phone: '' },
        memo: ' 전화 접수 ',
      })
    );

    expect(result.issues).toEqual([]);
    expect(result.payload).toEqual({
      channelOrderId: 'SO-1',
      salesChannel: '3pl',
      customer: { id: CUSTOMER, name: '주문자' },
      shippingAddress: {
        recipientName: '받는 분',
        phone: '010-0000-0000',
        postalCode: '00000',
        roadAddress: '도로명 1',
        detailAddress: '101호',
      },
      lines: [
        {
          variantId: V1,
          productName: '상품 A',
          quantity: 2,
          unitPrice: 1500,
          totalPrice: 3000,
        },
      ],
      totalAmount: 3000,
      shippingFee: 0,
      memo: '전화 접수',
    });
  });

  it('판매처와 입력 차수를 함께 보내고 판매처 주문번호는 64자까지 받는다', () => {
    const vendor = { manualVendorId: V2, manualInputBatchId: CUSTOMER };

    expect(buildManualOrder(input(vendor)).payload).toMatchObject(vendor);
    expect(
      buildManualOrder(input({ ...vendor, orderNo: 'a'.repeat(65) })).issues
    ).toEqual([
      { field: 'orderNo', message: '주문번호는 64자 이하로 적어 주세요.' },
    ]);
  });

  it('asks for whole won amounts', () => {
    const result = buildManualOrder(
      input({
        lines: [{ variantId: V1, label: 'A', quantity: 1, unitPrice: 1.5 }],
      })
    );
    expect(result.issues.map((i) => i.message)).toEqual([
      'A: 단가는 원 단위 정수로 적어 주세요.',
    ]);
  });

  it('keeps a zero price as a real price', () => {
    const result = buildManualOrder(
      input({
        lines: [{ variantId: V1, label: 'A', quantity: 1, unitPrice: 0 }],
      })
    );
    expect(result.payload?.lines[0]).toMatchObject({
      unitPrice: 0,
      totalPrice: 0,
    });
  });

  it('names every missing field the server would reject', () => {
    const result = buildManualOrder({
      orderNo: '',
      customerId: 'not-a-uuid',
      buyer: { email: 'wrong' },
      recipient: {
        name: '',
        phone: '',
        postalCode: '',
        roadAddress: '',
        detailAddress: '',
      },
      lines: [],
    });

    expect(result.payload).toBeNull();
    expect(result.issues.map((i) => i.field)).toEqual([
      'orderNo',
      'customerId',
      'buyerEmail',
      'recipientName',
      'recipientPhone',
      'postalCode',
      'roadAddress',
      'detailAddress',
      'lines',
    ]);
  });

  it('refuses lines without a sales option, a whole quantity, or a unit price', () => {
    const result = buildManualOrder(
      input({
        lines: [
          { label: '재고상품', quantity: 1, unitPrice: 100 },
          { variantId: V2, label: '상품 B', quantity: 1.5, unitPrice: null },
        ],
      })
    );

    expect(result.issues.map((i) => i.message)).toEqual([
      '재고상품: 판매상품 옵션으로 담아 주세요.',
      '상품 B: 수량은 1 이상의 정수로 적어 주세요.',
      '상품 B: 단가를 입력해 주세요. 무상이면 0을 적어 주세요.',
    ]);
  });
});

describe('generateManualOrderNo', () => {
  it('uses the date and a random suffix', () => {
    expect(generateManualOrderNo(new Date(2026, 0, 2), () => 0)).toBe(
      'SO-20260102-AAAAAA'
    );
  });
});

describe('describeSaveError', () => {
  it('shows the server sentence for an order number that is already saved', () => {
    const error = new CustomError({
      message: '주문번호 SO-1 로 저장된 주문이 이미 있습니다.',
      statusCode: 409,
    });
    expect(describeSaveError(error)).toEqual({
      kind: 'duplicate',
      message: error.message,
    });
  });

  it('treats a lost response as safe to retry with the same number', () => {
    expect(
      describeSaveError(
        new CustomError({ message: 'Network Error', statusCode: 500 })
      ).kind
    ).toBe('retry');
  });

  it('reports a rejected request as an input problem', () => {
    expect(
      describeSaveError(
        new CustomError({
          message: 'lines should not be empty',
          statusCode: 400,
        })
      )
    ).toEqual({
      kind: 'invalid',
      message:
        '저장하지 못했습니다. 입력값을 확인해 주세요. (lines should not be empty)',
    });
  });
});
