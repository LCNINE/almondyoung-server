import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { SalesOrderFilterDto } from './sales-order-filter.dto';

describe('SalesOrderFilterDto.channels', () => {
  it.each([
    { input: ' naver, ,coupang, ', expected: ['naver', 'coupang'] },
    { input: [' naver ', '', ' coupang '], expected: ['naver', 'coupang'] },
    { input: ['medusa,naver', 'coupang,3pl'], expected: ['medusa', 'naver', 'coupang', '3pl'] },
    { input: 'naver', expected: ['naver'] },
    { input: ' , ', expected: [] },
    { input: [], expected: [] },
    { input: undefined, expected: undefined },
  ])('$input 를 채널 목록으로 변환한다', ({ input, expected }) => {
    const dto = plainToInstance(SalesOrderFilterDto, { channels: input });

    expect(dto.channels).toEqual(expected);
    expect(validateSync(dto)).toEqual([]);
  });

  it.each([
    { channels: 'naver,invalid' },
    { channels: ['coupang', 'invalid'] },
    { channels: ['naver', 123] },
    { channels: 123 },
    { channels: { channel: 'naver' } },
  ])('잘못된 채널 값 %j 는 거절한다', ({ channels }) => {
    const dto = plainToInstance(SalesOrderFilterDto, { channels });

    expect(validateSync(dto).map((error) => error.property)).toEqual(['channels']);
  });

  it('기존 channel 과 channels 를 함께 받는다', () => {
    const dto = plainToInstance(SalesOrderFilterDto, { channel: 'medusa', channels: 'naver,coupang' });

    expect(dto.channel).toBe('medusa');
    expect(dto.channels).toEqual(['naver', 'coupang']);
    expect(validateSync(dto)).toEqual([]);
  });

  it('기존 단일 채널의 검증을 유지한다', () => {
    expect(validateSync(plainToInstance(SalesOrderFilterDto, { channel: 'naver' }))).toEqual([]);
    expect(
      validateSync(plainToInstance(SalesOrderFilterDto, { channel: 'invalid' })).map((error) => error.property),
    ).toEqual(['channel']);
  });
});

describe('SalesOrderFilterDto.manualVendorId', () => {
  it.each(['none', '11111111-1111-4111-8111-111111111111', undefined])('%s 를 받는다', (manualVendorId) => {
    expect(validateSync(plainToInstance(SalesOrderFilterDto, { manualVendorId }))).toEqual([]);
  });

  it('다른 값은 거절한다', () => {
    expect(validateSync(plainToInstance(SalesOrderFilterDto, { manualVendorId: 'abc' }))).toHaveLength(1);
  });
});

describe('SalesOrderFilterDto 송장 출력 조건', () => {
  const warehouseId = '11111111-1111-4111-8111-111111111111';

  it('창고·줄과 송장 출력 검색 조건을 받는다', () => {
    const dto = plainToInstance(SalesOrderFilterDto, {
      preparationWarehouseId: warehouseId,
      preparationRow: 'all',
      preparationOrderedFrom: '2026-12-01',
      preparationOrderedTo: '2026-12-08',
      preparationChannels: 'naver,coupang',
      preparationHolders: 'own',
      preparationKind: 'apart',
      preparationShipmentIds: `${warehouseId},22222222-2222-4222-8222-222222222222`,
    });

    expect(dto.preparationShipmentIds).toEqual([warehouseId, '22222222-2222-4222-8222-222222222222']);
    expect(dto.preparationChannels).toEqual(['naver', 'coupang']);
    expect(dto.preparationHolders).toEqual(['own']);
    expect(validateSync(dto)).toEqual([]);
  });

  it.each([
    [{ preparationWarehouseId: warehouseId }, ['preparationRow']],
    [{ preparationRow: 'ready' }, ['preparationWarehouseId']],
    [{ preparationWarehouseId: warehouseId, preparationRow: 'shipped' }, ['preparationRow']],
    [
      { preparationWarehouseId: warehouseId, preparationRow: 'ready', preparationShipmentIds: 'abc' },
      ['preparationShipmentIds'],
    ],
    [{ preparationWarehouseId: warehouseId, preparationRow: 'ready', preparationKind: 'other' }, ['preparationKind']],
    [
      { preparationWarehouseId: warehouseId, preparationRow: 'ready', preparationOrderedFrom: '2026-13-01' },
      ['preparationOrderedFrom'],
    ],
  ])('%j 는 거절한다', (input, properties) => {
    expect(validateSync(plainToInstance(SalesOrderFilterDto, input)).map((error) => error.property)).toEqual(
      properties,
    );
  });
});

describe('SalesOrderFilterDto CS 보조 검색어', () => {
  const invalidFields = (input: Record<string, unknown>) =>
    validateSync(plainToInstance(SalesOrderFilterDto, input)).map((error) => error.property);

  it.each(['orderNo', 'product', 'trackingNo'])('%s 기준과 검색어를 함께 받는다', (secondaryKeywordType) => {
    expect(invalidFields({ secondaryKeywordType, secondaryKeyword: '123' })).toEqual([]);
  });

  it('타입·검색어 누락, 지원하지 않는 기준, 공백과 과도한 길이를 거절한다', () => {
    expect(invalidFields({ secondaryKeywordType: 'orderNo' })).toEqual(['secondaryKeyword']);
    expect(invalidFields({ secondaryKeyword: '123' })).toEqual(['secondaryKeywordType']);
    expect(invalidFields({ secondaryKeywordType: 'all', secondaryKeyword: '123' })).toEqual(['secondaryKeywordType']);
    expect(invalidFields({ secondaryKeywordType: 'orderNo', secondaryKeyword: '   ' })).toEqual(['secondaryKeyword']);
    expect(invalidFields({ secondaryKeywordType: 'orderNo', secondaryKeyword: 'x'.repeat(129) })).toEqual([
      'secondaryKeyword',
    ]);
  });

  it('기본 검색과 날짜 단독 요청은 그대로 받는다', () => {
    expect(invalidFields({ keywordType: 'orderNo', keyword: '123' })).toEqual([]);
    expect(invalidFields({ startDate: '2026-12-10', endDate: '2026-12-10' })).toEqual([]);
  });
});
