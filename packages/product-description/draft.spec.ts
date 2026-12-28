import {
  isExtractResult,
  type ExtractResult,
  type ExtractedFacts,
  type ExtractedImage,
  IMAGE_KINDS,
  chunkFileIds,
  mergeExtractResults,
  mergeKeptResults,
  readExtraction,
  suggestLeftOut,
  toLegacyExtractResult,
} from './draft';

const NO_FACTS: ExtractedFacts = {
  brand: '',
  capacity: '',
  origin: '',
  composition: '',
  expiry: '',
  manufacturer: '',
  material: '',
  weight: '',
  dimensions: '',
};

function image(order: number, over: Partial<ExtractedImage> = {}): ExtractedImage {
  return {
    fileId: `f${order}`,
    order,
    kind: '제품컷',
    content: `사진 ${order}`,
    sameProduct: true,
    duplicateOf: null,
    ...over,
  };
}

const from = (text: string, ...orders: number[]) => ({ text, sourceFileIds: orders.map((order) => `f${order}`) });

function result(over: Partial<ExtractResult> = {}): ExtractResult {
  return {
    images: [],
    facts: {
      brand: '',
      capacity: '',
      origin: '',
      composition: '',
      expiry: '',
      manufacturer: '',
      material: '',
      weight: '',
      dimensions: '',
    },
    factSources: {},
    features: [],
    usageSteps: [],
    cautions: [],
    ...over,
  };
}

describe('chunkFileIds', () => {
  it('나누어떨어지지 않아도 마지막 청크에 나머지를 담는다', () => {
    expect(chunkFileIds(['a', 'b', 'c', 'd', 'e'], 2)).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
  });

  it('청크 크기 이하면 한 덩어리다', () => {
    expect(chunkFileIds(['a', 'b'], 8)).toEqual([['a', 'b']]);
  });

  it('빈 목록이면 청크도 없다 — 호출 0회', () => {
    expect(chunkFileIds([], 8)).toEqual([]);
  });
});

describe('mergeExtractResults', () => {
  it('사진은 고른 순서대로 늘어놓는다', () => {
    const merged = mergeExtractResults([
      result({ images: [image(3), image(2)] }),
      result({ images: [image(0), image(1)] }),
    ]);

    expect(merged.images.map(({ fileId }) => fileId)).toEqual(['f0', 'f1', 'f2', 'f3']);
  });

  it('글자가 같은 특징은 출처를 합쳐 하나로 만든다', () => {
    const merged = mergeExtractResults([
      result({ features: [from('발색이 선명함', 0), from('점도가 낮음', 1)] }),
      result({ features: [from(' 발색이 선명함 ', 9, 0)] }),
    ]);

    expect(merged.features).toEqual([from('발색이 선명함', 0, 9), from('점도가 낮음', 1)]);
  });

  it('다시 나온 같은 파일은 앞 사진과 같은 사진으로 표시한다', () => {
    const merged = mergeExtractResults([
      result({ images: [image(0)] }),
      result({ images: [image(8, { fileId: 'f0' }), image(9)] }),
    ]);

    expect(merged.images.map(({ duplicateOf }) => duplicateOf)).toEqual([null, 'f0', null]);
  });

  it('쓴 값을 말한 사진을 상품정보의 출처로 남긴다', () => {
    const merged = mergeExtractResults([
      result({ facts: { ...NO_FACTS, brand: 'A' }, factSources: { brand: ['f0'] } }),
      result({ facts: { ...NO_FACTS, brand: 'B', origin: '미국' }, factSources: { brand: ['f8'], origin: ['f8'] } }),
      result({ facts: { ...NO_FACTS, brand: 'A' }, factSources: { brand: ['f16'] } }),
    ]);

    expect(merged.facts).toMatchObject({ brand: 'A', origin: '미국' });
    expect(merged.factSources).toEqual({ brand: ['f0', 'f16'], origin: ['f8'] });
  });

  // 스펙표가 뒤쪽 청크에 있으면 앞 청크의 빈 값이 결과를 덮어선 안 된다.
  it('앞 청크가 비운 항목을 뒤 청크가 채운다', () => {
    const merged = mergeExtractResults([
      result({
        facts: {
          brand: 'Permablend',
          capacity: '',
          origin: '',
          composition: '',
          expiry: '',
          manufacturer: '',
          material: '',
          weight: '',
          dimensions: '',
        },
      }),
      result({
        facts: {
          brand: '',
          capacity: '15ml',
          origin: '미국',
          composition: '',
          expiry: '',
          manufacturer: '',
          material: '',
          weight: '',
          dimensions: '',
        },
      }),
    ]);

    expect(merged.facts.brand).toBe('Permablend');
    expect(merged.facts.capacity).toBe('15ml');
    expect(merged.facts.origin).toBe('미국');
  });

  it('같은 항목이 청크마다 다르면 먼저 채운 값을 지킨다', () => {
    const merged = mergeExtractResults([
      result({
        facts: {
          brand: 'Permablend',
          capacity: '',
          origin: '',
          composition: '',
          expiry: '',
          manufacturer: '',
          material: '',
          weight: '',
          dimensions: '',
        },
      }),
      result({
        facts: {
          brand: 'Tina Davies',
          capacity: '',
          origin: '',
          composition: '',
          expiry: '',
          manufacturer: '',
          material: '',
          weight: '',
          dimensions: '',
        },
      }),
    ]);

    expect(merged.facts.brand).toBe('Permablend');
  });

  it('목록 항목은 모두 모은다', () => {
    const merged = mergeExtractResults([
      result({ features: [from('발색이 선명함', 0)], cautions: [from('개봉 후 냉장', 0)] }),
      result({ features: [from('점도가 낮음', 8)], usageSteps: [from('잘 흔든다', 8)] }),
    ]);

    expect(merged.features).toEqual([from('발색이 선명함', 0), from('점도가 낮음', 8)]);
    expect(merged.cautions).toEqual([from('개봉 후 냉장', 0)]);
    expect(merged.usageSteps).toEqual([from('잘 흔든다', 8)]);
  });
});

describe('mergeKeptResults', () => {
  const chunks = [
    result({
      images: [image(0, { sameProduct: false }), image(1)],
      facts: { ...NO_FACTS, brand: '남의 브랜드', origin: '중국', capacity: '10ml', weight: '5g' },
      factSources: { brand: ['f0'], origin: ['f0', 'f1'], capacity: ['f1'] },
      features: [from('남의 특징', 0), from('둘 다 말함', 0, 1)],
    }),
    result({
      images: [image(8)],
      facts: { ...NO_FACTS, brand: '우리 브랜드', material: '면' },
      factSources: { brand: ['f8'] },
      features: [from('우리 특징', 8), { text: '출처 없음', sourceFileIds: [] }],
    }),
  ];

  it('뺀 사진과 그 사진만 출처인 문장을 뺀다', () => {
    const kept = mergeKeptResults(chunks, [0]);

    expect(kept.images.map(({ fileId }) => fileId)).toEqual(['f1', 'f8']);
    expect(kept.features).toEqual([from('둘 다 말함', 1), from('우리 특징', 8)]);
  });

  it('뺀 사진에서만 읽은 상품정보는 빼고, 남은 사진이 말한 값을 쓴다', () => {
    const { facts, factSources } = mergeKeptResults(chunks, [0]);

    expect(facts).toEqual({ ...NO_FACTS, brand: '우리 브랜드', origin: '중국', capacity: '10ml', material: '면' });
    expect(factSources).toEqual({ brand: ['f8'], origin: ['f1'], capacity: ['f1'] });
  });

  it('뺀 사진이 없으면 출처를 모르는 상품정보도 남긴다', () => {
    expect(mergeKeptResults(chunks, []).facts).toMatchObject({ brand: '남의 브랜드', weight: '5g' });
  });

  it('두 번 고른 같은 파일은 한쪽만 빼도 문장이 남는다', () => {
    const twice = [
      result({ images: [image(0)], features: [from('특징', 0)] }),
      result({ images: [image(8, { fileId: 'f0' })], features: [from('다른 특징', 0)] }),
    ];
    const kept = mergeKeptResults(twice, suggestLeftOut(mergeExtractResults(twice).images));

    expect(kept.images.map(({ order }) => order)).toEqual([0]);
    expect(kept.features.map(({ text }) => text)).toEqual(['특징', '다른 특징']);
  });
});

describe('suggestLeftOut', () => {
  it('다른 상품으로 보이는 사진과 같은 사진을 고른다', () => {
    const images = [image(0), image(1, { sameProduct: false }), image(2, { duplicateOf: 'f0' })];

    expect(suggestLeftOut(images)).toEqual([1, 2]);
  });

  it('모두 다른 상품으로 보여도 모두 고른다', () => {
    expect(suggestLeftOut([image(0, { sameProduct: false })])).toEqual([0]);
  });
});

describe('isExtractResult', () => {
  const good = result({ images: [image(0)], factSources: { brand: ['f0'] }, features: [from('가벼움', 0)] });

  it('기대한 모양만 받는다', () => {
    expect(isExtractResult(good)).toBe(true);
    expect(isExtractResult(readExtraction(null, [{ fileId: 'f0', order: 0 }], false))).toBe(true);
  });

  it.each([
    null,
    '<html>',
    {},
    toLegacyExtractResult(good),
    { ...good, images: [{ ...image(0), order: '0' }] },
    { ...good, images: [{ ...image(0), kind: '모르는 것' }] },
    { ...good, facts: {} },
    { ...good, factSources: { brand: 'f0' } },
    { ...good, features: ['가벼움'] },
  ])('다른 모양은 받지 않는다: %j', (value) => {
    expect(isExtractResult(value)).toBe(false);
  });
});

describe('readExtraction', () => {
  const photos = [8, 9, 10].map((order) => ({ fileId: `f${order}`, order }));
  const read = (raw: unknown, hasName = true) => readExtraction(raw, photos, hasName);
  const said = (photo: number, over: object = {}) => ({
    photo,
    kind: '제품컷',
    content: '병',
    sameProduct: true,
    duplicateOf: 0,
    ...over,
  });

  it('옵션 색상 사진을 따로 가린다', () => {
    expect(IMAGE_KINDS).toContain('옵션색상');
  });

  it('요청한 사진마다 하나씩, 고른 순서로 돌려준다', () => {
    const { images } = read({
      images: [said(11), said(9), said(9, { content: '두 번째' }), said(1), said(99)],
    });

    expect(images).toEqual([
      image(8, { content: '병' }),
      image(9, { kind: '기타', content: '' }),
      image(10, { content: '병' }),
    ]);
  });

  it('같은 사진은 앞 사진만 가리킨다', () => {
    const { images } = read({
      images: [said(9, { duplicateOf: 10 }), said(10, { duplicateOf: 9 }), said(11, { duplicateOf: 3 })],
    });

    expect(images.map(({ duplicateOf }) => duplicateOf)).toEqual([null, 'f8', null]);
  });

  it('모르는 번호와 되풀이한 번호는 출처로 쓰지 않는다', () => {
    const { features, factSources } = read({
      features: [
        { text: '가벼움', photos: [10, 9, 9, 1, 'x'] },
        { text: '  ', photos: [9] },
        { text: '모름', photos: [77] },
      ],
      facts: { brand: 'A' },
      factSources: { brand: [11, 50] },
    });

    expect(features).toEqual([from('가벼움', 8, 9)]);
    expect(factSources).toEqual({ brand: ['f10'] });
  });

  it('같은 사진에서 읽은 글은 모델이 말한 사진만 출처로 둔다', () => {
    const extraction = read({
      images: [said(11, { duplicateOf: 10 }), said(10, { duplicateOf: 9 })],
      facts: { origin: '중국', brand: 'A' },
      factSources: { origin: [11], brand: [9, 11] },
      features: [
        { text: '뺀 사진에만 있는 말', photos: [11] },
        { text: '둘 다 보이는 말', photos: [9, 11] },
      ],
    });
    const kept = mergeKeptResults([extraction], suggestLeftOut(extraction.images));

    expect(extraction.features).toEqual([from('뺀 사진에만 있는 말', 10), from('둘 다 보이는 말', 8, 10)]);
    expect(kept.features).toEqual([from('둘 다 보이는 말', 8)]);
    expect(kept.facts).toEqual({ ...NO_FACTS, brand: 'A' });
  });

  it('상품명이 없으면 다른 상품이라고 하지 않는다', () => {
    const raw = { images: [said(9, { sameProduct: false })] };

    expect(read(raw).images[0].sameProduct).toBe(false);
    expect(read(raw, false).images[0].sameProduct).toBe(true);
  });

  it.each([null, 'x', 3, [], {}, { images: 'x', facts: [], features: {} }])(
    '모양이 깨져도 사진은 남긴다: %p',
    (raw) => {
      const extraction = read(raw);

      expect(extraction.images).toHaveLength(3);
      expect(extraction.facts).toEqual(NO_FACTS);
      expect(extraction.features).toEqual([]);
    },
  );
});

describe('toLegacyExtractResult', () => {
  it('옛 화면에는 문장을 글자로만 준다', () => {
    const legacy = toLegacyExtractResult(
      result({
        images: [image(0)],
        features: [from('가벼움', 0)],
        usageSteps: [{ text: '흔든다', sourceFileIds: [] }],
      }),
    );

    expect(legacy).toEqual({
      images: [{ fileId: 'f0', kind: '제품컷', content: '사진 0' }],
      facts: NO_FACTS,
      features: ['가벼움'],
      usageSteps: ['흔든다'],
      cautions: [],
    });
  });
});
