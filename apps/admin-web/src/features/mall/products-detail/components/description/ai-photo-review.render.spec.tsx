/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import {
  type DraftReply,
  type SentDraft,
  readingOf,
  readSent,
  reply,
} from './ai-draft.fixture';
import { AiDraftButton } from './ai-draft-button';
import type { PhotoPrint } from './same-photos';

const mockFetch = jest.fn<Promise<DraftReply>, [string, string, AbortSignal]>();
const mockShrink = jest.fn<Promise<File>, [File]>();
const mockPrints = jest.fn<Promise<PhotoPrint[]>, [File[], AbortSignal]>();
const mockUpload = jest.fn<
  Promise<{ id: string }>,
  [File, { signal?: AbortSignal }]
>();

jest.mock('@/lib/api/fetch-with-refresh', () => ({
  fetchWithRefresh: (
    url: string,
    init: { body: string; signal: AbortSignal }
  ) => mockFetch(url.split('/').pop() ?? '', init.body, init.signal),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID: 'description',
  uploadFileToFileService: (file: File, options: { signal?: AbortSignal }) =>
    mockUpload(file, options),
}));
jest.mock('./read-photo-prints', () => ({
  readPhotoPrints: (files: File[], signal: AbortSignal) =>
    mockPrints(files, signal),
}));
jest.mock('./shrink-image', () => ({
  shrinkImageForAi: (file: File) => mockShrink(file),
}));
jest.mock('@/lib/utils/file-url', () => ({
  resolvePublicFileUrl: (id: string) => `/files/${id}`,
}));
jest.mock('sonner', () => ({
  toast: {
    loading: jest.fn(),
    success: jest.fn(),
    error: jest.fn(),
    dismiss: jest.fn(),
  },
}));

const onGenerated = jest.fn();
const onBusyChange = jest.fn();

function answer(respond: (sent: SentDraft, path: string) => DraftReply) {
  mockFetch.mockImplementation((path, body) =>
    Promise.resolve(respond(readSent(body), path))
  );
}

function choose(count: number) {
  const { container } = view;
  const input = container.querySelector('input');

  if (!input) {
    throw new Error('사진 고르는 칸이 없다');
  }

  const files = Array.from(
    { length: count },
    (_, index) => new File(['x'], `f${index}`)
  );

  fireEvent.change(input, { target: { files } });
}

const printOf = (index: number, size = index): PhotoPrint => ({
  size,
  hash: `${size}`,
  width: 1,
  height: 1,
  cells: null,
});

async function pick(count: number) {
  choose(count);
  await screen.findByText(/^사진 \d+장을 읽었어요/);
}

const tile = (name: RegExp) => screen.getByRole('button', { name });
const writeButton = () =>
  screen.getByRole('button', { name: '이 사진으로 쓰기' });
const writtenOrders = () =>
  mockFetch.mock.calls
    .filter(([path]) => path === 'compose')
    .map(([, body]) => readSent(body).images.map(({ order }) => order));

let view: ReturnType<typeof render>;

beforeEach(() => {
  jest.clearAllMocks();
  onGenerated.mockResolvedValue(true);
  mockPrints.mockImplementation((files) =>
    Promise.resolve(files.map((_, index) => printOf(index)))
  );
  mockShrink.mockImplementation((file) => Promise.resolve(file));
  mockUpload.mockImplementation((file) => Promise.resolve({ id: file.name }));
  answer((sent, path) =>
    path === 'compose'
      ? reply({ markdown: '# 글', keywords: ['브러쉬'] })
      : reply({
          result: readingOf(sent, [
            {},
            { sameProduct: false },
            { duplicateOf: 'f0' },
            { kind: '옵션색상', content: '핑크' },
          ]),
        })
  );
  view = render(
    <AiDraftButton
      isOpen
      productName="브러쉬"
      onGenerated={onGenerated}
      onBusyChange={onBusyChange}
    />
  );
});

afterEach(cleanup);

it('고른 순서대로 무엇으로 읽었는지 보여 주고, 다른 상품과 같은 사진은 까닭과 함께 빼 둔다', async () => {
  await pick(4);

  const tiles = screen.getAllByRole('button', { pressed: true });

  expect(tiles.map(({ textContent }) => textContent)).toEqual([
    expect.stringContaining('1. 제품컷'),
    expect.stringContaining('4. 옵션색상'),
  ]);
  expect(tile(/2\. 제품컷/).textContent).toContain('다른 상품으로 보여요');
  expect(tile(/3\. 제품컷/).textContent).toContain('1번과 같은 사진이에요');
  expect(tile(/1\. 제품컷/).textContent).toContain('f0 내용');
  expect(writtenOrders()).toEqual([]);
});

it('사진을 누르면 빼거나 다시 넣고, 남긴 사진으로만 쓴다', async () => {
  await pick(4);
  fireEvent.click(tile(/2\. 제품컷/));
  fireEvent.click(tile(/1\. 제품컷/));
  fireEvent.click(writeButton());

  await waitFor(() =>
    expect(onGenerated).toHaveBeenCalledWith('# 글', { productInfo: {} }, [
      '브러쉬',
    ])
  );
  expect(writtenOrders()).toEqual([[1, 3]]);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
  expect(screen.queryByText('이 사진으로 쓰기')).toBeNull();
});

it('모두 빼면 쓸 수 없다', async () => {
  await pick(1);
  fireEvent.click(tile(/1\. 제품컷/));

  expect(writeButton()).toHaveProperty('disabled', true);
  expect(screen.getByText('읽은 사진을 한 장 이상 남겨 주세요.')).toBeTruthy();
});

it('취소하면 먼저 묻고, 그만두면 글을 쓰지 않는다', async () => {
  await pick(1);
  expect(onBusyChange).toHaveBeenLastCalledWith(true);

  fireEvent.click(screen.getByText('취소'));
  fireEvent.click(screen.getByText('계속 확인하기'));
  expect(writeButton()).toBeTruthy();

  fireEvent.click(screen.getByText('취소'));
  fireEvent.click(screen.getByText('그만두기'));

  await waitFor(() =>
    expect(screen.queryByText('이 사진으로 쓰기')).toBeNull()
  );
  expect(onGenerated).not.toHaveBeenCalled();
  expect(writtenOrders()).toEqual([]);
  expect(onBusyChange).toHaveBeenLastCalledWith(false);
});

it('못 읽은 사진만 다시 읽고, 누른 것은 그대로 둔다', async () => {
  let isBroken = true;
  answer((sent) =>
    isBroken && sent.startOrder === 8
      ? reply({}, 500)
      : reply({ result: readingOf(sent) })
  );
  await pick(9);

  expect(screen.getByText('사진 1장을 읽지 못했어요.')).toBeTruthy();
  expect(tile(/9\./).textContent).toContain('읽지 못했어요');

  fireEvent.click(tile(/1\. 제품컷/));
  isBroken = false;
  mockFetch.mockClear();
  fireEvent.click(screen.getByText('다시 읽기'));

  await waitFor(() =>
    expect(tile(/9\. 제품컷/).textContent).toContain('f8 내용')
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
  expect(screen.queryByText('다시 읽기')).toBeNull();
  expect(tile(/1\. 제품컷/).getAttribute('aria-pressed')).toBe('false');
});

it('글쓰기가 안 되면 사진을 다시 읽지 않고 다시 쓴다', async () => {
  await pick(1);
  mockFetch.mockClear();
  mockFetch.mockResolvedValueOnce(
    reply({ message: '잠시 뒤에 해 주세요.' }, 429)
  );
  fireEvent.click(writeButton());

  expect(await screen.findByText('잠시 뒤에 해 주세요.')).toBeTruthy();
  expect(onGenerated).not.toHaveBeenCalled();

  fireEvent.click(writeButton());

  await waitFor(() => expect(onGenerated).toHaveBeenCalled());
  expect(mockFetch.mock.calls.map(([path]) => path)).toEqual([
    'compose',
    'compose',
  ]);
});

it('쓰는 동안 화면을 떠나면 요청을 끊고 글을 넣지 않는다', async () => {
  await pick(1);
  let signal: AbortSignal | undefined;
  mockFetch.mockImplementation((_path, _body, sent) => {
    signal = sent;

    return new Promise((_resolve, reject) => {
      sent.addEventListener('abort', () => reject(new Error('aborted')));
    });
  });
  fireEvent.click(writeButton());
  await waitFor(() => expect(signal).toBeDefined());
  view.unmount();

  expect(signal?.aborted).toBe(true);
  await act(async () => {
    await Promise.resolve();
  });
  expect(onGenerated).not.toHaveBeenCalled();
});

it('사진을 줄이는 동안 화면을 떠나면 올리지 않는다', async () => {
  let shrunk: (file: File) => void = () => undefined;
  mockShrink.mockImplementation(
    () =>
      new Promise((resolve) => {
        shrunk = resolve;
      })
  );
  choose(1);
  await waitFor(() => expect(mockShrink).toHaveBeenCalled());
  view.unmount();
  await act(async () => {
    shrunk(new File(['x'], 'f0'));
    await new Promise((resolve) => setTimeout(resolve, 0));
  });

  expect(mockUpload).not.toHaveBeenCalled();
});

it('올리는 동안 화면을 떠나면 올리던 것도 멈춘다', async () => {
  mockUpload.mockImplementation(() => new Promise(() => undefined));
  choose(1);
  await waitFor(() => expect(mockUpload).toHaveBeenCalled());
  const signal = mockUpload.mock.calls[0][1].signal;

  expect(signal?.aborted).toBe(false);
  view.unmount();
  expect(signal?.aborted).toBe(true);
});

it('모두 다른 상품으로 보이면 모두 빼 두고, 고를 때까지 쓰지 않는다', async () => {
  const wrong = { sameProduct: false };
  answer((sent, path) =>
    path === 'compose'
      ? reply({ markdown: '# 글' })
      : reply({ result: readingOf(sent, [wrong, wrong]) })
  );
  await pick(2);

  expect(screen.queryAllByRole('button', { pressed: true })).toEqual([]);
  expect(writeButton()).toHaveProperty('disabled', true);
  expect(
    screen.getByText(
      '사진이 모두 다른 상품으로 보여요. 그래도 쓰려면 넣을 사진을 눌러 주세요.'
    )
  ).toBeTruthy();

  fireEvent.click(tile(/2\. 제품컷/));
  fireEvent.click(writeButton());

  await waitFor(() => expect(writtenOrders()).toEqual([[1]]));
});

it('글이 없는 답이면 사진 확인으로 돌아와 다시 쓸 수 있다', async () => {
  answer((sent, path) =>
    path === 'compose' ? reply({}) : reply({ result: readingOf(sent) })
  );
  await pick(1);
  fireEvent.click(writeButton());

  expect(await screen.findByText('AI 초안 생성에 실패했습니다.')).toBeTruthy();
  expect(writeButton()).toHaveProperty('disabled', false);
  expect(onGenerated).not.toHaveBeenCalled();
});

it('다른 묶음에 있는 같은 사진도 미리 빼고, 누르면 다시 넣는다', async () => {
  answer((sent, path) =>
    path === 'compose'
      ? reply({ markdown: '# 글' })
      : reply({ result: readingOf(sent) })
  );
  mockPrints.mockImplementation((files) =>
    Promise.resolve(files.map((_, index) => printOf(index, index % 10)))
  );
  await pick(11);

  const repeated = tile(/11\. 제품컷/);

  expect(mockUpload).toHaveBeenCalledTimes(11);
  expect(repeated.textContent).toContain('1번과 같은 사진이에요');
  expect(repeated.getAttribute('aria-pressed')).toBe('false');

  fireEvent.click(repeated);
  fireEvent.click(writeButton());

  await waitFor(() => expect(writtenOrders()[0]).toHaveLength(11));
});

it('같은 사진을 찾는 동안 화면을 떠나면 멈추고 올리지 않는다', async () => {
  mockPrints.mockImplementation(
    (_, signal) =>
      new Promise((_resolve, reject) => {
        signal.addEventListener('abort', () => reject(new Error('aborted')));
      })
  );
  choose(1);
  await waitFor(() => expect(mockPrints).toHaveBeenCalled());
  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });

  expect(mockPrints.mock.calls[0][1].aborted).toBe(true);
  expect(mockUpload).not.toHaveBeenCalled();
});

it('같은 사진을 찾지 못하는 오류가 나도 초안은 만든다', async () => {
  mockPrints.mockRejectedValue(new Error('no canvas'));
  await pick(1);

  expect(mockUpload).toHaveBeenCalledTimes(1);
});
