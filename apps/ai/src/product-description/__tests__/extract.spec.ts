import { extractProductFacts } from '../services/extract';
import { fakeAnthropic, fileIdOf } from './anthropic.fixture';

const PNG = Buffer.from('89504e470d0a1a0a00000000', 'hex');
const FACTS = { brand: 'A', origin: '미국' };
const ALL_FACTS = {
  brand: 'A',
  origin: '미국',
  capacity: '',
  composition: '',
  expiry: '',
  manufacturer: '',
  material: '',
  weight: '',
  dimensions: '',
};
const ANSWER = {
  images: [
    { photo: 9, kind: '제품컷', content: '병', sameProduct: true, duplicateOf: 0 },
    { photo: 10, kind: '옵션색상', content: '핑크', sameProduct: false, duplicateOf: 9 },
  ],
  facts: FACTS,
  factSources: { brand: [9], origin: [3] },
  features: [
    { text: '가벼움', photos: [9, 44] },
    { text: '모름', photos: [] },
  ],
  usageSteps: [],
  cautions: [],
};

beforeEach(() => {
  jest.spyOn(console, 'info').mockImplementation(() => undefined);
  jest.spyOn(console, 'error').mockImplementation(() => undefined);
  jest
    .spyOn(global, 'fetch')
    .mockImplementation(() => Promise.resolve(new Response(PNG, { headers: { 'content-type': 'image/png' } })));
});

afterEach(() => jest.restoreAllMocks());

describe('extractProductFacts', () => {
  it('사진마다 바로 앞에 번호를 붙이고, 번호가 청크를 넘어 이어진다', async () => {
    const { client, sent } = fakeAnthropic(JSON.stringify(ANSWER));

    await extractProductFacts(client, [fileIdOf(1), fileIdOf(2)], { productName: '속눈썹 브러쉬', startOrder: 8 });

    const { content } = sent[0].messages[0];

    expect(content.map(({ type, text }) => (type === 'text' ? text : type)).slice(0, 4)).toEqual([
      '사진 9:',
      'image',
      '사진 10:',
      'image',
    ]);
    expect(content[4].text).toContain('상품명: 속눈썹 브러쉬');
    expect(JSON.stringify(content)).not.toContain(fileIdOf(1));
  });

  it('사진과 문장의 출처를 파일로 돌려준다', async () => {
    const { client } = fakeAnthropic(JSON.stringify(ANSWER));
    const response = await extractProductFacts(client, [fileIdOf(1), fileIdOf(2)], {
      productName: '속눈썹 브러쉬',
      startOrder: 8,
    });

    expect(await response.json()).toEqual({
      result: {
        images: [
          { fileId: fileIdOf(1), order: 8, kind: '제품컷', content: '병', sameProduct: true, duplicateOf: null },
          {
            fileId: fileIdOf(2),
            order: 9,
            kind: '옵션색상',
            content: '핑크',
            sameProduct: false,
            duplicateOf: fileIdOf(1),
          },
        ],
        facts: ALL_FACTS,
        factSources: { brand: [fileIdOf(1)] },
        features: [{ text: '가벼움', sourceFileIds: [fileIdOf(1)] }],
        usageSteps: [],
        cautions: [],
      },
    });
  });

  it('순서를 보내지 않는 옛 화면에는 지금 모양 그대로 준다', async () => {
    const answer = {
      ...ANSWER,
      features: [
        { text: '가벼움', photos: [1] },
        { text: '모름', photos: [] },
      ],
    };
    const { client, sent } = fakeAnthropic(JSON.stringify(answer));
    const response = await extractProductFacts(client, [fileIdOf(1)], {});

    expect(sent[0].messages[0].content[0].text).toBe('사진 1:');
    expect(await response.json()).toEqual({
      result: {
        images: [{ fileId: fileIdOf(1), kind: '기타', content: '' }],
        facts: ALL_FACTS,
        features: ['가벼움'],
        usageSteps: [],
        cautions: [],
      },
    });
  });

  it('한 번에 온 같은 파일은 한 번만 읽는다', async () => {
    const { client, sent } = fakeAnthropic(JSON.stringify(ANSWER));
    const response = await extractProductFacts(client, [fileIdOf(1), fileIdOf(1), fileIdOf(2)], { startOrder: 0 });

    expect(sent[0].messages[0].content.filter(({ type }) => type === 'image')).toHaveLength(2);
    expect(await response.json()).toMatchObject({ result: { images: [{ order: 0 }, { order: 2 }] } });
  });

  it.each(['{"images": [', '[]', 'null'])('읽을 수 없는 답이면 502 다: %p', async (answer) => {
    const { client } = fakeAnthropic(answer, 'max_tokens');

    expect((await extractProductFacts(client, [fileIdOf(1)], { startOrder: 0 })).status).toBe(502);
  });
});
