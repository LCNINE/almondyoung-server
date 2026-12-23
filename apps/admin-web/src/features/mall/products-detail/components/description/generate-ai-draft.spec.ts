import {
  generateAiDraft,
  listDraftPhotos,
  readDraftPhotos,
  splitDraftPhotos,
  writeAiDraft,
} from './generate-ai-draft';

const mockFetch = jest.fn();

jest.mock('@/lib/api/fetch-with-refresh', () => ({
  fetchWithRefresh: (url: string, init: { body: string }) =>
    mockFetch(url.split('/').pop(), JSON.parse(init.body)),
}));

const signal = new AbortController().signal;
const FACTS = {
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

type ExtractBody = { fileIds: string[]; startOrder: number };

const read = ({ fileIds, startOrder }: ExtractBody) => ({
  images: fileIds.map((fileId, index) => ({
    fileId,
    order: startOrder + index,
    kind: '제품컷',
    content: `${fileId} 내용`,
    sameProduct: true,
    duplicateOf: null,
  })),
  facts: { ...FACTS, origin: `${fileIds[0]} 나라` },
  factSources: { origin: [fileIds[0]] },
  features: fileIds.map((fileId) => ({
    text: `${fileId} 특징`,
    sourceFileIds: [fileId],
  })),
  usageSteps: [],
  cautions: [],
});

const reply = (body: object, status = 200) => ({
  ok: status < 400,
  status,
  json: () => Promise.resolve(body),
});

const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `f${index}`);

beforeEach(() => {
  mockFetch.mockReset();
  mockFetch.mockImplementation((_path: string, body: ExtractBody) =>
    Promise.resolve(reply({ result: read(body) }))
  );
});

it('사진을 나눠 읽을 때 상품명과 이어지는 순서를 보낸다', async () => {
  const onProgress = jest.fn();
  const chunks = await readDraftPhotos(splitDraftPhotos(ids(10)), {
    productName: '브러쉬',
    signal,
    onProgress,
  });

  expect(mockFetch.mock.calls).toEqual([
    ['extract', { fileIds: ids(8), productName: '브러쉬', startOrder: 0 }],
    [
      'extract',
      { fileIds: ['f8', 'f9'], productName: '브러쉬', startOrder: 8 },
    ],
  ]);
  expect(listDraftPhotos(chunks).map(({ fileId }) => fileId)).toEqual(ids(10));
  expect(onProgress).toHaveBeenLastCalledWith(2, 2);
});

it('한 묶음을 못 읽어도 나머지를 남기고, 못 읽은 사진만 다시 읽는다', async () => {
  mockFetch.mockImplementation((_path: string, body: ExtractBody) =>
    Promise.resolve(
      body.startOrder === 0
        ? reply({ message: '너무 많아요.' }, 429)
        : reply({ result: read(body) })
    )
  );

  const first = await readDraftPhotos(splitDraftPhotos(ids(10)), { signal });

  expect(listDraftPhotos(first).map(({ isRead }) => isRead)).toEqual([
    ...Array.from({ length: 8 }, () => false),
    true,
    true,
  ]);
  expect(first[0].error).toBe('너무 많아요.');

  mockFetch.mockClear();
  mockFetch.mockImplementation((_path: string, body: ExtractBody) =>
    Promise.resolve(reply({ result: read(body) }))
  );

  const second = await readDraftPhotos(first, { signal });

  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(mockFetch.mock.calls[0][1].startOrder).toBe(0);
  expect(listDraftPhotos(second).every(({ isRead }) => isRead)).toBe(true);
});

it('그만두면 못 읽은 것으로 치지 않고 멈춘다', async () => {
  const controller = new AbortController();
  mockFetch.mockImplementation(() => {
    controller.abort();

    return Promise.reject(new Error('aborted'));
  });

  await expect(
    readDraftPhotos(splitDraftPhotos(ids(1)), { signal: controller.signal })
  ).rejects.toThrow('aborted');
});

it('뺀 사진과 그 사진만 출처인 내용을 보내지 않고, 상품정보로도 권하지 않는다', async () => {
  const chunks = await readDraftPhotos(splitDraftPhotos(ids(3)), { signal });
  mockFetch.mockClear();
  mockFetch.mockResolvedValue(
    reply({ markdown: '# 글', truncated: false, keywords: ['브러쉬'] })
  );

  const draft = await writeAiDraft(chunks, [0], {
    productName: '브러쉬',
    presetId: 'p1',
    signal,
  });
  const [path, body] = mockFetch.mock.calls[0];

  expect(path).toBe('compose');
  expect(body).toMatchObject({ productName: '브러쉬', presetId: 'p1' });
  expect(JSON.stringify(body)).not.toContain('f0');
  expect(JSON.stringify(body)).toContain('f1 특징');
  expect(draft).toEqual({
    markdown: '# 글',
    truncated: false,
    keywords: ['브러쉬'],
    suggestion: { productInfo: {} },
  });
});

it('끝내 못 읽은 사진도 빼지 않았으면 글에 넣도록 보낸다', async () => {
  mockFetch.mockImplementation((path: string, body: ExtractBody) =>
    Promise.resolve(
      path === 'compose'
        ? reply({ markdown: '# 글' })
        : body.startOrder === 0
          ? reply({}, 500)
          : reply({ result: read(body) })
    )
  );

  const chunks = await readDraftPhotos(splitDraftPhotos(ids(9)), { signal });
  await writeAiDraft(chunks, [1], { signal });
  const [, body] = mockFetch.mock.calls[2];

  expect(
    body.result.images.map(({ fileId }: { fileId: string }) => fileId)
  ).toEqual(ids(9).filter((fileId) => fileId !== 'f1'));
});

it('사진을 확인하지 않는 화면은 고른 사진을 모두 써서 한 번에 만든다', async () => {
  mockFetch.mockImplementation((path: string, body: ExtractBody) =>
    Promise.resolve(
      path === 'compose'
        ? reply({ markdown: '# 글' })
        : reply({
            result: {
              ...read(body),
              images: read(body).images.map((image) => ({
                ...image,
                sameProduct: false,
              })),
            },
          })
    )
  );

  const { markdown } = await generateAiDraft({ fileIds: ids(2), hint: '짧게' });
  const [, body] = mockFetch.mock.calls[1];

  expect(markdown).toBe('# 글');
  expect(body.hint).toBe('짧게');
  expect(body.result.images).toHaveLength(2);
});

it('사진을 확인하지 않는 화면은 읽지 못하면 쓰지 않는다', async () => {
  mockFetch.mockResolvedValue(reply({ message: '못 읽었어요.' }, 502));

  await expect(generateAiDraft({ fileIds: ids(1) })).rejects.toThrow(
    '못 읽었어요.'
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
});
