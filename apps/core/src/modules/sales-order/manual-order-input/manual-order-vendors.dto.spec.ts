import type { Type } from '@nestjs/common';
import { createGlobalValidationPipe } from '../../../platform/http/validation-pipe';
import {
  CreateManualOrderVendorDto,
  LookupManualOrderNosDto,
  LookupManualOrderProductMatchesDto,
  ManualOrderColumnMappingDto,
  UpdateManualOrderVendorDto,
} from './manual-order-vendors.dto';

const pipe = createGlobalValidationPipe();
const parse = (metatype: Type<unknown>, body: unknown): Promise<unknown> =>
  pipe.transform(body, { type: 'body', metatype });

const columns = {
  orderNo: 'A',
  recipientName: 'B',
  recipientPhone: 'C',
  postalCode: 'D',
  roadAddress: 'E',
  productName: 'F',
  quantity: 'AZ',
};

describe('ManualOrderColumnMappingDto', () => {
  it('필수 열과 선택 열을 받는다', async () => {
    const body = { headerRow: 1, columns: { ...columns, optionName: 'ZZ' } };

    await expect(parse(ManualOrderColumnMappingDto, body)).resolves.toEqual(body);
  });

  it.each([
    ['모르는 키', { ...columns, memo: 'G' }],
    ['필수 열 빠짐', { ...columns, quantity: undefined }],
    ['소문자', { ...columns, quantity: 'a' }],
    ['ZZ 를 넘는 열', { ...columns, quantity: 'AAA' }],
    ['null 선택 열', { ...columns, optionName: null }],
    ['배열', ['A']],
    ['없음', undefined],
  ])('%s을 거절한다', async (_, value) => {
    await expect(parse(ManualOrderColumnMappingDto, { headerRow: 1, columns: value })).rejects.toThrow();
  });
});

describe('판매처 본문', () => {
  it('이름 앞뒤 공백을 지운다', async () => {
    await expect(parse(CreateManualOrderVendorDto, { name: ' 예시거래처 ' })).resolves.toEqual({
      name: '예시거래처',
    });
  });

  it.each([
    { name: '  ' },
    { name: '가'.repeat(101) },
    { name: '예시', categoryId: 'abc' },
    { name: '예시', site: 'other' },
    { name: '예시', siteUrl: 'javascript:alert(1)' },
    { name: '예시', feeRate: 101 },
    { name: '예시', feeRate: 1.234 },
  ])('%j 은 거절한다', async (body) => {
    await expect(parse(CreateManualOrderVendorDto, body)).rejects.toThrow();
  });

  it('수정은 보낸 칸만 받고 분류만 null 로 지운다', async () => {
    await expect(parse(UpdateManualOrderVendorDto, { isActive: false })).resolves.toEqual({ isActive: false });
    await expect(parse(UpdateManualOrderVendorDto, { categoryId: null })).resolves.toEqual({ categoryId: null });
    await expect(parse(UpdateManualOrderVendorDto, { name: null })).rejects.toThrow();
    await expect(parse(UpdateManualOrderVendorDto, { sortOrder: null })).rejects.toThrow();
  });
});

describe('LookupManualOrderProductMatchesDto', () => {
  it('옵션이 없으면 빈 옵션으로 본다', async () => {
    await expect(parse(LookupManualOrderProductMatchesDto, { items: [{ sourceName: ' 상품 ' }] })).resolves.toEqual({
      items: [{ sourceName: '상품', sourceOption: '' }],
    });
  });

  it('1000개를 넘으면 거절한다', async () => {
    const items = Array.from({ length: 1001 }, (_, i) => ({ sourceName: `상품${i}` }));

    await expect(parse(LookupManualOrderProductMatchesDto, { items })).rejects.toThrow();
  });
});

describe('LookupManualOrderNosDto', () => {
  it('저장할 때처럼 앞뒤 공백을 떼고 길이를 본다', async () => {
    const longest = 'a'.repeat(64);

    await expect(parse(LookupManualOrderNosDto, { orderNos: [' A-1 ', ` ${longest} `] })).resolves.toEqual({
      orderNos: ['A-1', longest],
    });
    await expect(parse(LookupManualOrderNosDto, { orderNos: ['  '] })).rejects.toThrow();
    await expect(parse(LookupManualOrderNosDto, { orderNos: [`${longest}a`] })).rejects.toThrow();
    await expect(parse(LookupManualOrderNosDto, { orderNos: [1] })).rejects.toThrow();
    await expect(parse(LookupManualOrderNosDto, { orderNos: 'A-1' })).rejects.toThrow();
  });
});
