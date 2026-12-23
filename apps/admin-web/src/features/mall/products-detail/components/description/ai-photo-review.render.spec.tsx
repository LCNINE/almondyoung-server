/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { AiDraftButton } from './ai-draft-button';

const mockFetch = jest.fn();

jest.mock('@/lib/api/fetch-with-refresh', () => ({
  fetchWithRefresh: (
    url: string,
    init: { body: string; signal: AbortSignal }
  ) => mockFetch(url.split('/').pop(), JSON.parse(init.body), init.signal),
}));
jest.mock('@/lib/api/domains/files/upload.client', () => ({
  PRODUCT_DESCRIPTION_IMAGE_CONTEXT_ID: 'description',
  uploadFileToFileService: (file: File) => Promise.resolve({ id: file.name }),
}));
jest.mock('./shrink-image', () => ({
  shrinkImageForAi: (file: File) => Promise.resolve(file),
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

type Body = { fileIds: string[]; startOrder: number };

const reply = (body: object, status = 200) => ({
  ok: status < 400,
  status,
  json: () => Promise.resolve(body),
});

const read = ({ fileIds, startOrder }: Body, over: object[] = []) =>
  reply({
    result: {
      images: fileIds.map((fileId, index) => ({
        fileId,
        order: startOrder + index,
        kind: '제품컷',
        content: `${fileId} 내용`,
        sameProduct: true,
        duplicateOf: null,
        ...over[index],
      })),
      facts: {},
      factSources: {},
      features: [],
      usageSteps: [],
      cautions: [],
    },
  });

async function pick(count: number) {
  const { container } = view;
  const input = container.querySelector('input');

  if (!input) {
    throw new Error('사진 고르는 칸이 없다');
  }

  const files = Array.from(
    { length: count },
    (_, index) => new File(['x'], `f${index}`)
  );

  await act(async () => {
    fireEvent.change(input, { target: { files } });
    await Promise.resolve();
  });
  await screen.findByText(/^사진 \d+장을 읽었어요/);
}

const tile = (name: RegExp) => screen.getByRole('button', { name });
const writeButton = () =>
  screen.getByRole('button', { name: '이 사진으로 쓰기' });
const writtenOrders = () =>
  mockFetch.mock.calls
    .filter(([path]) => path === 'compose')
    .map(([, body]) =>
      body.result.images.map(({ order }: { order: number }) => order)
    );

let view: ReturnType<typeof render>;

beforeEach(() => {
  jest.clearAllMocks();
  onGenerated.mockResolvedValue(true);
  mockFetch.mockImplementation((path: string, body: Body) =>
    Promise.resolve(
      path === 'compose'
        ? reply({ markdown: '# 글', keywords: ['브러쉬'] })
        : read(body, [
            {},
            { sameProduct: false },
            { duplicateOf: 'f0' },
            { kind: '옵션색상', content: '핑크' },
          ])
    )
  );
  view = render(
    <AiDraftButton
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
  mockFetch.mockImplementation((_path: string, body: Body) =>
    Promise.resolve(
      isBroken && body.startOrder === 8 ? reply({}, 500) : read(body)
    )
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
  mockFetch.mockImplementation(
    (_path: string, _body: Body, sent: AbortSignal) => {
      signal = sent;

      return new Promise((_resolve, reject) => {
        sent.addEventListener('abort', () => reject(new Error('aborted')));
      });
    }
  );
  fireEvent.click(writeButton());
  await waitFor(() => expect(signal).toBeDefined());
  view.unmount();

  expect(signal?.aborted).toBe(true);
  await act(async () => {
    await Promise.resolve();
  });
  expect(onGenerated).not.toHaveBeenCalled();
});
