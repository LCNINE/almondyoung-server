import {
  fillEmptyProductInfo,
  toProductInfoDraft,
  toProductInfoSaveDto,
} from './product-info-fill';

const current = {
  brand: '',
  productInfo: { capacity: '50ml', origin: '   ' },
};

describe('fillEmptyProductInfo', () => {
  it('빈 칸만 채우고 채운 칸을 알려 준다', () => {
    const { next, filled } = fillEmptyProductInfo(current, {
      brand: '백억언니',
      productInfo: { capacity: '1매', origin: '일본', composition: '1EA' },
    });

    expect(next).toEqual({
      brand: '백억언니',
      productInfo: { capacity: '50ml', origin: '일본', composition: '1EA' },
    });
    expect(filled).toEqual(['brand', 'origin', 'composition']);
  });

  it('제안이 없으면 아무것도 바꾸지 않는다', () => {
    expect(fillEmptyProductInfo(current, { productInfo: {} })).toEqual({
      next: current,
      filled: [],
    });
  });
});

describe('toProductInfoSaveDto', () => {
  it('기본 정보 탭과 같은 규칙으로 빈 칸을 뺀다', () => {
    expect(toProductInfoSaveDto(current)).toEqual({
      brand: null,
      productInfo: { capacity: '50ml' },
    });
  });

  it('모두 비우면 상품정보는 null 이다', () => {
    expect(
      toProductInfoSaveDto({ brand: ' ', productInfo: { usage: '' } })
    ).toEqual({ brand: null, productInfo: null });
  });
});

describe('toProductInfoDraft', () => {
  it('저장된 값이 없으면 빈 칸으로 연다', () => {
    expect(toProductInfoDraft(null, null)).toEqual({
      brand: '',
      productInfo: {},
    });
  });
});
