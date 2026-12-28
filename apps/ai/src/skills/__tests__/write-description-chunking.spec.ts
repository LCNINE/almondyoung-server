import type { ExtractResult } from '@packages/product-description';
import { productCatalogSkill } from '../product-catalog/skill';
import type { SkillContext } from '../types';

const extractCalls: string[][] = [];
const extractOptions: { productName?: string; startOrder?: number }[] = [];
let wrongProduct: string[] = [];
let brokenAnswer = false;
let inFlight = 0;
let peakInFlight = 0;

jest.mock('../../product-description/services/anthropic', () => ({
  getAnthropicClient: () => ({}),
}));

jest.mock('../../product-description/services/extract', () => ({
  extractProductFacts: async (
    _client: unknown,
    fileIds: string[],
    options: { productName?: string; startOrder?: number },
  ) => {
    extractCalls.push(fileIds);
    extractOptions.push(options);
    inFlight += 1;
    peakInFlight = Math.max(peakInFlight, inFlight);
    // 다음 마이크로태스크까지 붙잡아 둬야 동시 실행 수가 측정된다.
    await new Promise((resolve) => setTimeout(resolve, 5));
    inFlight -= 1;
    const result: ExtractResult = {
      images: fileIds.map((fileId, index) => ({
        fileId,
        order: (options.startOrder ?? 0) + index,
        kind: '제품컷',
        content: `${fileId} 병`,
        sameProduct: !wrongProduct.includes(fileId),
        duplicateOf: null,
      })),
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
      features: fileIds.map((fileId) => ({ text: `${fileId} 특징`, sourceFileIds: [fileId] })),
      usageSteps: [],
      cautions: [],
    };
    return Response.json(brokenAnswer ? { ok: true } : { result });
  },
}));

let composedImages = 0;
let composedFeatures: string[] = [];

jest.mock('../../product-description/services/compose', () => ({
  composeProductDescription: (_client: unknown, request: { result: ExtractResult }) => {
    composedImages = request.result.images.length;
    composedFeatures = request.result.features.map(({ text }) => text);
    return Promise.resolve(Response.json({ markdown: '# 본문', keywords: ['브러쉬'], unplaced: ['f9'] }));
  },
}));

const writeDescription = productCatalogSkill.tools.find(
  (tool) => tool.definition.name === 'write_product_description',
)!;

const ctx: SkillContext = {
  coreHeaders: () => Promise.resolve({}),
  coreApiUrl: 'http://core',
  fileServiceUrl: 'http://files',
  attachments: [],
};

describe('write_product_description 이미지 청킹', () => {
  beforeEach(() => {
    extractCalls.length = 0;
    extractOptions.length = 0;
    wrongProduct = [];
    brokenAnswer = false;
    composedImages = 0;
    inFlight = 0;
    peakInFlight = 0;
  });

  // 청킹 전에는 9장부터 추출이 400 을 내서 이 도구가 항상 실패했다.
  it('8장을 넘으면 나눠 추출하고 결과를 합쳐 한 번 작성한다', async () => {
    const fileIds = Array.from({ length: 10 }, (_, i) => `f${i}`);

    const result = await writeDescription.execute({ fileIds }, ctx);

    expect(extractCalls.map((chunk) => chunk.length)).toEqual([8, 2]);
    expect(composedImages).toBe(10);
    expect(result).toMatchObject({ ok: true, markdown: '# 본문', unplacedPhotos: ['f9'] });
  });

  it('8장 이하면 추출은 한 번', async () => {
    await writeDescription.execute({ fileIds: ['a', 'b'] }, ctx);

    expect(extractCalls).toEqual([['a', 'b']]);
  });

  // fileIds 는 모델이 주는 배열이라 개수 상한이 없다. 통째로 병렬로 돌리면 청크마다
  // 원본 + base64 사본을 동시에 물어 메모리가 장수에 비례해 튄다.
  it('장수가 아무리 많아도 동시 추출은 3개를 넘지 않는다', async () => {
    const fileIds = Array.from({ length: 100 }, (_, i) => `f${i}`);

    await writeDescription.execute({ fileIds }, ctx);

    expect(extractCalls).toHaveLength(13);
    expect(peakInFlight).toBeLessThanOrEqual(3);
    expect(composedImages).toBe(100);
  });

  it('청크마다 상품명과 이어지는 순서를 넘긴다', async () => {
    const fileIds = Array.from({ length: 10 }, (_, i) => `f${i}`);

    const result = await writeDescription.execute({ fileIds, productName: '브러쉬' }, ctx);

    expect(extractOptions).toEqual([
      { productName: '브러쉬', startOrder: 0 },
      { productName: '브러쉬', startOrder: 8 },
    ]);
    expect(result).toMatchObject({ keywords: ['브러쉬'], leftOutPhotos: [] });
  });

  it('다른 상품 사진과 같은 사진을 빼고, 뺀 사진을 알려 준다', async () => {
    wrongProduct = ['f1'];
    const fileIds = ['f0', 'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f0'];

    const result = await writeDescription.execute({ fileIds, productName: '브러쉬' }, ctx);

    expect(composedImages).toBe(7);
    expect(composedFeatures).not.toContain('f1 특징');
    expect(composedFeatures).toContain('f0 특징');
    expect(result).toMatchObject({
      ok: true,
      leftOutPhotos: [
        { photo: 2, fileId: 'f1', readAs: 'f1 병', reason: '다른 상품으로 보임' },
        { photo: 9, fileId: 'f0', readAs: 'f0 병', reason: '앞 사진과 같은 사진' },
      ],
    });
  });

  it('사진이 모두 다른 상품으로 보이면 쓰지 않고, 그 사진을 돌려주며 묻게 한다', async () => {
    wrongProduct = ['a', 'b'];
    const fileIds = ['a', 'b', 'a'];

    const asked = await writeDescription.execute({ fileIds, productName: '브러쉬' }, ctx);

    expect(composedImages).toBe(0);
    expect(asked).toEqual({
      ok: false,
      error: expect.stringContaining('keepAllPhotos'),
      leftOutPhotos: [
        { photo: 1, fileId: 'a', readAs: 'a 병', reason: '다른 상품으로 보임' },
        { photo: 2, fileId: 'b', readAs: 'b 병', reason: '다른 상품으로 보임' },
        { photo: 3, fileId: 'a', readAs: 'a 병', reason: '다른 상품으로 보임' },
      ],
    });

    const written = await writeDescription.execute({ fileIds, productName: '브러쉬', keepAllPhotos: true }, ctx);

    expect(composedImages).toBe(3);
    expect(written).toMatchObject({ ok: true, leftOutPhotos: [] });
  });

  it('모두 쓰라고 하면 같은 사진도 다른 상품 사진도 빼지 않는다', async () => {
    wrongProduct = ['a'];

    const result = await writeDescription.execute(
      { fileIds: ['a', 'b', 'c'], productName: '브러쉬', keepAllPhotos: true },
      ctx,
    );

    expect(extractOptions[0].productName).toBe('브러쉬');
    expect(composedImages).toBe(3);
    expect(composedFeatures).toContain('a 특징');
    expect(result).toMatchObject({ leftOutPhotos: [] });
  });

  it('빼 둔 사진을 되살리는 방법을 도구와 지시문이 똑같이 말한다', () => {
    expect(writeDescription.definition.input_schema.properties).toHaveProperty('keepAllPhotos.type', 'boolean');
    expect(productCatalogSkill.instructions).toContain('keepAllPhotos');
    expect(productCatalogSkill.instructions).not.toContain('상품명 없이 다시');
  });

  it('읽은 결과가 기대한 모양이 아니면 실패로 알린다', async () => {
    brokenAnswer = true;

    expect(await writeDescription.execute({ fileIds: ['a'] }, ctx)).toMatchObject({
      error: '상세 정보 추출 결과를 읽지 못했다',
    });
    expect(composedImages).toBe(0);
  });
});
