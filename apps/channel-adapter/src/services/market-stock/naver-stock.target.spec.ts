import type { NaverOriginProduct } from '../../zods/naver/naver.product.zod';
import { resolveNaverStockTarget } from './naver-stock.target';

type OptionInfo = NaverOriginProduct['detailAttribute']['optionInfo'];

const product = (optionInfo: OptionInfo): NaverOriginProduct => ({
  statusType: 'SALE',
  stockQuantity: 7,
  detailAttribute: { optionInfo },
});

const NOT_HERE = { kind: 'unsupported', reason: '이 상품에 없는 옵션입니다' };

describe('resolveNaverStockTarget', () => {
  it('조합형 옵션이면 조회한 사용 여부를 그대로 싣는다', () => {
    const read = product({ optionCombinations: [{ id: 11, usable: false }] });

    expect(resolveNaverStockTarget(read, '11')).toEqual({ kind: 'combination', id: 11, usable: false });
  });

  it('재고 관리를 켠 표준형 옵션이면 조회한 사용 여부를 그대로 싣는다', () => {
    const read = product({ useStockManagement: true, optionStandards: [{ id: 21, usable: true }] });

    expect(resolveNaverStockTarget(read, '21')).toEqual({ kind: 'standard', id: 21, usable: true });
  });

  it.each([false, null, undefined])('표준형의 재고 관리가 %s 면 보내지 않는다', (useStockManagement) => {
    const read = product({ useStockManagement, optionStandards: [{ id: 21, usable: true }] });

    expect(resolveNaverStockTarget(read, '21')).toEqual({
      kind: 'unsupported',
      reason: '표준형 옵션의 재고 관리가 꺼져 있습니다',
    });
  });

  it.each<[string, OptionInfo]>([
    ['조합형', { optionCombinations: [{ id: 11, usable: true }] }],
    ['표준형', { useStockManagement: true, optionStandards: [{ id: 21, usable: true }] }],
  ])('%s 옵션 목록에 없는 번호는 보내지 않는다', (_kind, optionInfo) => {
    expect(resolveNaverStockTarget(product(optionInfo), '999')).toEqual(NOT_HERE);
  });

  // 조합형이 함께 있어도 단독형이 먼저다.
  it('단독형 옵션이 하나라도 있으면 보내지 않는다', () => {
    const read = product({ optionSimple: [{ id: 1 }], optionCombinations: [{ id: 11, usable: true }] });

    expect(resolveNaverStockTarget(read, '11')).toEqual({
      kind: 'unsupported',
      reason: '단독형 옵션은 네이버에 옵션별 재고가 없습니다',
    });
  });

  it.each<[string, OptionInfo]>([
    ['옵션 정보가 null', null],
    ['옵션 정보가 없음', undefined],
    ['목록이 전부 비었음', { optionSimple: [], optionCombinations: [], optionStandards: [] }],
    ['직접입력형만 있음', { optionCustom: [{ id: 1 }], optionCombinations: null }],
  ])('%s → 상품 재고', (_case, optionInfo) => {
    expect(resolveNaverStockTarget(product(optionInfo), '200')).toEqual({ kind: 'product' });
  });
});
