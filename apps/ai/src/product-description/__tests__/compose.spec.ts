import { type ExtractedImage, isRecord, mergeKeptResults, toText } from '@packages/product-description';
import { composeProductDescription } from '../services/compose';
import { parseMarkdown } from '@packages/product-description/testing/parse-markdown';
import { fakeAnthropic, fileIdOf } from './anthropic.fixture';

jest.mock('../services/parse-markdown', () => ({ loadMarkdownParser: () => Promise.resolve(parseMarkdown) }));

const image = (order: number, over: Partial<ExtractedImage> = {}): ExtractedImage => ({
  fileId: fileIdOf(order),
  order,
  kind: '사용예시',
  content: `사진 ${order} 내용`,
  sameProduct: true,
  duplicateOf: null,
  ...over,
});
const from = (text: string, ...orders: number[]) => ({ text, sourceFileIds: orders.map(fileIdOf) });
const FACTS = {
  brand: 'A',
  capacity: '',
  origin: '중국',
  composition: '',
  expiry: '',
  manufacturer: '',
  material: '',
  weight: '',
  dimensions: '',
};
const RESULT = {
  images: [
    image(1),
    image(2, { kind: '옵션색상', content: '핑크' }),
    image(3, { sameProduct: false }),
    image(4, { kind: '옵션색상', content: '블랙' }),
  ],
  facts: FACTS,
  factSources: { brand: [fileIdOf(1)], origin: [fileIdOf(3)] },
  features: [from('가벼움', 1), from('남의 특징', 3), from('여러 색', 2, 4)],
  usageSteps: [],
  cautions: [],
};

async function writtenIn(response: Response): Promise<string> {
  const body: unknown = await response.json();

  return isRecord(body) ? toText(body.markdown) : '';
}

function placesIn(markdown: string): string[] {
  return [...markdown.matchAll(/fileId="([^"]+)"/g)].map(([, fileId]) => fileId);
}

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
});

afterEach(() => jest.restoreAllMocks());

describe('composeProductDescription', () => {
  it('뺀 사진과 그 사진만 출처인 문장을 보내지 않고 글에도 넣지 않는다', async () => {
    const { client, sent } = fakeAnthropic('# 제목\n\n### 색\n글\n[[src-2]]\n\n### 무게\n글\n[[src-1]]');
    const response = await composeProductDescription(client, { result: mergeKeptResults([RESULT], [3]) });
    const request = JSON.stringify(sent[0]);
    const markdown = await writtenIn(response);

    expect(request).toContain('사진 1 내용');
    expect(request).not.toContain('사진 3 내용');
    expect(request).not.toContain('남의 특징');
    expect(request).not.toContain('중국');
    expect(request).not.toContain(fileIdOf(1));
    expect(placesIn(markdown)).toEqual([2, 4, 1].map(fileIdOf));
    expect(markdown).not.toContain('[[');
  });

  it('다시 넣은 사진은 다른 상품으로 보여도 쓴다', async () => {
    const { client, sent } = fakeAnthropic('# 제목\n\n글');
    const response = await composeProductDescription(client, { result: RESULT });

    expect(JSON.stringify(sent[0])).toContain('남의 특징');
    expect(placesIn(await writtenIn(response)).sort()).toEqual([1, 2, 3, 4].map(fileIdOf));
  });

  it('해시태그를 본문에서 빼서 검색 키워드로 돌려준다', async () => {
    const { client } = fakeAnthropic('# 제목\n\n글\n\n#브러쉬 #속눈썹 #펌', 'max_tokens');
    const response = await composeProductDescription(client, { result: { ...RESULT, images: [image(1)] } });

    expect(await response.json()).toEqual({
      markdown: `# 제목\n\n글\n\n::product-image{fileId="${fileIdOf(1)}" alt=""}`,
      truncated: true,
      keywords: ['브러쉬', '속눈썹', '펌'],
      unplaced: [],
    });
  });

  it('글에 넣지 못한 사진을 알린다', async () => {
    const { client } = fakeAnthropic('# 제목\n\n글');
    const response = await composeProductDescription(client, {
      result: { ...RESULT, images: [image(1), image(2, { fileId: 'broken' })] },
    });

    expect(await response.json()).toMatchObject({ unplaced: ['broken'] });
  });

  it('옛 화면의 요청을 그대로 받는다', async () => {
    const { client, sent } = fakeAnthropic('# 제목\n\n글\n[[src-1]]');
    const response = await composeProductDescription(client, {
      result: {
        images: [
          { fileId: fileIdOf(1), kind: '기타', content: '가' },
          { fileId: fileIdOf(2), kind: '제품컷', content: '나' },
        ],
        facts: FACTS,
        features: ['가벼움'],
        usageSteps: ['흔든다'],
        cautions: ['냉장'],
      },
    });

    expect(sent[0].messages[0].content[0].text).toMatch(/가벼움.*흔든다.*냉장/);
    expect(placesIn(await writtenIn(response))).toEqual([2, 1].map(fileIdOf));
  });

  it('사진이 없으면 400, 글이 없으면 502 다', async () => {
    const { client } = fakeAnthropic('<!-- 확인 필요 -->');

    expect((await composeProductDescription(client, { result: { ...RESULT, images: [] } })).status).toBe(400);
    expect((await composeProductDescription(client, { result: RESULT })).status).toBe(502);
  });
});
