import {
  generateAiDraft,
  listDraftPhotos,
  readDraftPhotos,
  splitDraftPhotos,
  writeAiDraft,
} from './generate-ai-draft';
import {
  type DraftReply,
  type SentDraft,
  readingOf,
  readSent,
  reply,
} from './ai-draft.fixture';

const mockFetch = jest.fn<Promise<DraftReply>, [string, string]>();

jest.mock('@/lib/api/fetch-with-refresh', () => ({
  fetchWithRefresh: (url: string, init: { body: string }) =>
    mockFetch(url.split('/').pop() ?? '', init.body),
}));

const signal = new AbortController().signal;
const ids = (count: number) =>
  Array.from({ length: count }, (_, index) => `f${index}`);

function answer(respond: (sent: SentDraft, path: string) => DraftReply) {
  mockFetch.mockImplementation((path, body) =>
    Promise.resolve(respond(readSent(body), path))
  );
}

function sentTo(path: string): SentDraft[] {
  return mockFetch.mock.calls
    .filter(([called]) => called === path)
    .map(([, body]) => readSent(body));
}

const readAll = (sent: SentDraft) => reply({ result: readingOf(sent) });

beforeEach(() => {
  mockFetch.mockReset();
  answer(readAll);
});

it('사진을 나눠 읽을 때 상품명과 이어지는 순서를 보낸다', async () => {
  const onProgress = jest.fn();
  const chunks = await readDraftPhotos(splitDraftPhotos(ids(10)), {
    productName: '브러쉬',
    signal,
    onProgress,
  });

  expect(mockFetch.mock.calls).toEqual([
    [
      'extract',
      JSON.stringify({ fileIds: ids(8), productName: '브러쉬', startOrder: 0 }),
    ],
    [
      'extract',
      JSON.stringify({
        fileIds: ['f8', 'f9'],
        productName: '브러쉬',
        startOrder: 8,
      }),
    ],
  ]);
  expect(listDraftPhotos(chunks).map(({ fileId }) => fileId)).toEqual(ids(10));
  expect(onProgress).toHaveBeenLastCalledWith(2, 2);
});

it('한 묶음을 못 읽어도 나머지를 남기고, 못 읽은 사진만 다시 읽는다', async () => {
  answer((sent) =>
    sent.startOrder === 0
      ? reply({ message: '너무 많아요.' }, 429)
      : readAll(sent)
  );

  const first = await readDraftPhotos(splitDraftPhotos(ids(10)), { signal });

  expect(listDraftPhotos(first).map(({ isRead }) => isRead)).toEqual([
    ...Array.from({ length: 8 }, () => false),
    true,
    true,
  ]);
  expect(first[0].error).toBe('너무 많아요.');

  mockFetch.mockClear();
  answer(readAll);

  const second = await readDraftPhotos(first, { signal });

  expect(sentTo('extract').map(({ startOrder }) => startOrder)).toEqual([0]);
  expect(listDraftPhotos(second).every(({ isRead }) => isRead)).toBe(true);
});

const good = readingOf({ fileIds: ['f0', 'f1'], startOrder: 0 });

it.each([
  ['빈 답', {}],
  ['글자', '<html>'],
  ['옛 모양', { result: { ...good, features: ['가벼움'] } }],
  ['빠진 사진', { result: { ...good, images: good.images.slice(1) } }],
  [
    '남의 사진',
    { result: readingOf({ fileIds: ['x0', 'x1'], startOrder: 0 }) },
  ],
  [
    '다른 순서',
    { result: readingOf({ fileIds: ['f0', 'f1'], startOrder: 8 }) },
  ],
])('200 이어도 %s 이면 못 읽은 것으로 친다', async (_, body) => {
  answer(() => reply(body));

  const [chunk] = await readDraftPhotos(splitDraftPhotos(ids(2)), { signal });

  expect(chunk.result).toBeNull();
  expect(chunk.error).toBeTruthy();
});

it.each([
  {},
  '<html>',
  { markdown: 3 },
  { markdown: ' ' },
  null,
  { markdown: '# 글', truncated: 'true' },
  { markdown: '# 글', keywords: 42 },
  { markdown: '# 글', unplaced: 'f1' },
  { markdown: '# 글', keywords: ['브러쉬', 3] },
])('200 이어도 답의 모양이 다르면 글쓰기 실패로 친다: %j', async (body) => {
  answer((sent, path) => (path === 'compose' ? reply(body) : readAll(sent)));
  const chunks = await readDraftPhotos(splitDraftPhotos(ids(1)), { signal });

  await expect(writeAiDraft(chunks, [], { signal })).rejects.toThrow(
    'AI 초안 생성에 실패했습니다.'
  );
});

it('같은 파일이 두 묶음에 있어도 읽었는지를 순서로 가린다', async () => {
  answer((sent) => (sent.startOrder === 0 ? reply({}, 500) : readAll(sent)));

  const chunks = await readDraftPhotos(splitDraftPhotos([...ids(8), 'f0']), {
    signal,
  });
  const photos = listDraftPhotos(chunks);

  expect(photos[0].isRead).toBe(false);
  expect(photos[8].isRead).toBe(true);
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
  answer(() =>
    reply({
      markdown: '# 글',
      truncated: false,
      keywords: ['브러쉬'],
      unplaced: ['f2'],
    })
  );

  const draft = await writeAiDraft(chunks, [0], {
    productName: '브러쉬',
    presetId: 'p1',
    signal,
  });
  const [{ text }] = sentTo('compose');

  expect(text).toContain('"productName":"브러쉬","presetId":"p1"');
  expect(text).not.toContain('f0');
  expect(text).toContain('f1 특징');
  expect(draft).toEqual({
    markdown: '# 글',
    truncated: false,
    keywords: ['브러쉬'],
    unplaced: ['f2'],
    suggestion: { productInfo: {} },
  });
});

it('끝내 못 읽은 사진도 빼지 않았으면 글에 넣도록 보낸다', async () => {
  answer((sent, path) => {
    if (path === 'compose') {
      return reply({ markdown: '# 글' });
    }

    return sent.startOrder === 0 ? reply({}, 500) : readAll(sent);
  });

  const chunks = await readDraftPhotos(splitDraftPhotos(ids(9)), { signal });
  await writeAiDraft(chunks, [1], { signal });
  const [{ images }] = sentTo('compose');

  expect(images.map(({ fileId }) => fileId)).toEqual(
    ids(9).filter((fileId) => fileId !== 'f1')
  );
});

it('사진을 확인하지 않는 화면은 고른 사진을 모두 써서 한 번에 만든다', async () => {
  const flagged = { sameProduct: false, duplicateOf: null };
  answer((sent, path) =>
    path === 'compose'
      ? reply({ markdown: '# 글' })
      : reply({
          result: readingOf(sent, [flagged, { duplicateOf: 'f0' }]),
        })
  );

  const { markdown } = await generateAiDraft({ fileIds: ids(2), hint: '짧게' });
  const [{ images, text }] = sentTo('compose');

  expect(markdown).toBe('# 글');
  expect(text).toContain('"hint":"짧게"');
  expect(images).toHaveLength(2);
});

it('사진을 확인하지 않는 화면은 읽지 못하면 쓰지 않는다', async () => {
  answer(() => reply({ message: '못 읽었어요.' }, 502));

  await expect(generateAiDraft({ fileIds: ids(1) })).rejects.toThrow(
    '못 읽었어요.'
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
});

it('다른 묶음에 있는 같은 사진을 맨 앞 사진으로 이어 준다', async () => {
  answer((sent) =>
    reply({
      result: readingOf(
        sent,
        sent.startOrder === 0 ? [{}, { duplicateOf: 'f0' }] : []
      ),
    })
  );

  const chunks = await readDraftPhotos(splitDraftPhotos(ids(12)), { signal });
  const photos = listDraftPhotos(chunks, new Map([[11, 1]]));

  expect(photos[11].duplicateOf).toBe('f0');
  expect(photos[1].duplicateOf).toBe('f0');
  expect(photos[10].duplicateOf).toBeNull();
});

it('없어도 되는 칸이 빠진 답은 그대로 쓴다', async () => {
  answer((sent, path) =>
    path === 'compose' ? reply({ markdown: '# 글' }) : readAll(sent)
  );
  const chunks = await readDraftPhotos(splitDraftPhotos(ids(1)), { signal });

  await expect(writeAiDraft(chunks, [], { signal })).resolves.toMatchObject({
    markdown: '# 글',
    truncated: false,
    keywords: [],
    unplaced: [],
  });
});

it('한 묶음에 같은 파일이 두 번 있으면 한 번만 온 답으로 두 자리를 채운다', async () => {
  const whole = readingOf({ fileIds: ['f0', 'f0', 'f1'], startOrder: 0 });
  answer(() =>
    reply({
      result: {
        ...whole,
        images: whole.images.filter(({ order }) => order !== 1),
      },
    })
  );

  const chunks = await readDraftPhotos(splitDraftPhotos(['f0', 'f0', 'f1']), {
    signal,
  });

  expect(chunks[0].error).toBeUndefined();
  expect(
    listDraftPhotos(chunks).map(({ order, fileId, duplicateOf, isRead }) => [
      order,
      fileId,
      duplicateOf,
      isRead,
    ])
  ).toEqual([
    [0, 'f0', null, true],
    [1, 'f0', 'f0', true],
    [2, 'f1', null, true],
  ]);
});

it('AI 가 받는 길이보다 긴 상품명은 앞 200자만 보낸다', async () => {
  answer((sent, path) =>
    path === 'compose' ? reply({ markdown: '# 글' }) : readAll(sent)
  );
  const productName = `${'가'.repeat(199)}😀나머지`;

  await generateAiDraft({ fileIds: ids(1), productName });

  const sent = { productName: `${'가'.repeat(199)}😀` };

  expect(mockFetch.mock.calls.map(([, body]) => JSON.parse(body))).toEqual([
    expect.objectContaining(sent),
    expect.objectContaining(sent),
  ]);
});
