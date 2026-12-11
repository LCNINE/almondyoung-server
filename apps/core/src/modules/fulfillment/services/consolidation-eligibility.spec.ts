import { EligibilityLine, linesShipFromWarehouse, profileSupportsLines } from './consolidation-eligibility';

const line = (patch: Partial<EligibilityLine> = {}): EligibilityLine => ({
  salesOrderId: 'so-1',
  fulfillmentMode: 'in_house',
  skuStockType: 'stocked',
  skuProfileId: 'p1',
  ...patch,
});

describe('linesShipFromWarehouse', () => {
  it('자사 상자와 위탁 상자는 창고에서 싸는 상자다', () => {
    expect(linesShipFromWarehouse([line(), line()], 'p1')).toBe(true);
    expect(linesShipFromWarehouse([line({ fulfillmentMode: '3pl' })], 'p1')).toBe(true);
  });

  it('한 상자에 자사·위탁 라인이 섞이거나 직배·모드 없는 라인이 있으면 아니다', () => {
    expect(linesShipFromWarehouse([line(), line({ fulfillmentMode: '3pl' })], 'p1')).toBe(false);
    expect(linesShipFromWarehouse([line({ skuStockType: 'drop_shipped' })], 'p1')).toBe(false);
    expect(linesShipFromWarehouse([line({ fulfillmentMode: null })], 'p1')).toBe(false);
    expect(linesShipFromWarehouse([line({ skuProfileId: 'p2' })], 'p1')).toBe(false);
  });
});

describe('profileSupportsLines', () => {
  it('상자의 출고 모드를 프로필이 지원할 때만 받는다', () => {
    expect(profileSupportsLines(['in_house'], [line()])).toBe(true);
    expect(profileSupportsLines(['3pl'], [line({ fulfillmentMode: '3pl' })])).toBe(true);
    expect(profileSupportsLines(['3pl'], [line()])).toBe(false);
    expect(profileSupportsLines(['in_house'], [line({ fulfillmentMode: '3pl' })])).toBe(false);
    expect(profileSupportsLines(null, [line()])).toBe(false);
    expect(profileSupportsLines(['in_house'], [])).toBe(false);
  });
});
