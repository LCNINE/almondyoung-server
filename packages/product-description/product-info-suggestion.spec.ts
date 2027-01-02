import type { ExtractResult } from './draft';
import { isBlankSpecValue, toProductInfoSuggestion } from './product-info-suggestion';

const toSteps = (...texts: string[]) => texts.map((text) => ({ text, sourceFileIds: ['f1'] }));

function result(overrides: Partial<ExtractResult> = {}): ExtractResult {
  return {
    images: [],
    facts: {
      brand: '백억언니',
      capacity: '1매 / 7.5x10cm',
      origin: '-',
      composition: '1EA',
      expiry: '별도표기',
      manufacturer: '  ',
      material: 'PVC',
      weight: '',
      dimensions: '7.5 x 10cm',
    },
    factSources: {},
    features: [],
    usageSteps: toSteps('베이스 젤 경화 후 도안을 떼어 붙입니다', '탑젤로 마감합니다'),
    cautions: [],
    ...overrides,
  };
}

describe('toProductInfoSuggestion', () => {
  it('추출한 사실을 상품정보 칸 이름으로 옮긴다', () => {
    expect(toProductInfoSuggestion(result())).toEqual({
      brand: '백억언니',
      productInfo: {
        capacity: '1매 / 7.5x10cm',
        composition: '1EA',
        expirationDate: '별도표기',
        material: 'PVC',
        dimensions: '7.5 x 10cm',
        usage: '① 베이스 젤 경화 후 도안을 떼어 붙입니다\n② 탑젤로 마감합니다',
      },
    });
  });

  it('빈 값 표기는 버리고 상품번호는 만들지 않는다', () => {
    const suggestion = toProductInfoSuggestion(result());

    expect(suggestion.productInfo).not.toHaveProperty('origin');
    expect(suggestion.productInfo).not.toHaveProperty('manufacturer');
    expect(suggestion.productInfo).not.toHaveProperty('weight');
    expect(suggestion.productInfo).not.toHaveProperty('productNumber');
  });

  it('사용 단계가 없으면 사용방법을 만들지 않는다', () => {
    expect(toProductInfoSuggestion(result({ usageSteps: [] })).productInfo).not.toHaveProperty('usage');
  });

  it('사용 단계는 스무 개까지만 번호를 단다', () => {
    const steps = Array.from({ length: 25 }, (_, index) => `단계 ${index + 1}`);
    const usage = toProductInfoSuggestion(result({ usageSteps: toSteps(...steps) })).productInfo.usage ?? '';

    expect(usage.split('\n')).toHaveLength(20);
    expect(usage.endsWith('⑳ 단계 20')).toBe(true);
  });
});

describe('isBlankSpecValue', () => {
  it.each(['', '   ', '-', '—', '없음', '확인 필요', '확인필요'])('%p 는 빈 값이다', (value) => {
    expect(isBlankSpecValue(value)).toBe(true);
  });

  it('실제 값은 빈 값이 아니다', () => {
    expect(isBlankSpecValue('별도표기')).toBe(false);
  });
});
