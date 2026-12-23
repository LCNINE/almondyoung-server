/** @jest-environment jsdom */

import { readPhotoPrints } from './read-photo-prints';

const digest = jest.fn<Promise<ArrayBuffer>, [string, ArrayBuffer]>();
const decode = jest.fn<Promise<{ width: number; height: number }>, [File]>();
const close = jest.fn();

function fileOf(text: string): File {
  const file = new File([text], 'x');

  Object.defineProperty(file, 'arrayBuffer', {
    value: () => Promise.resolve(new ArrayBuffer(text.length)),
  });

  return file;
}

function setCrypto(subtle: unknown) {
  Object.defineProperty(globalThis, 'crypto', {
    configurable: true,
    value: { subtle },
  });
}

let signal: AbortSignal;
let controller: AbortController;

beforeEach(() => {
  jest.clearAllMocks();
  controller = new AbortController();
  signal = controller.signal;
  digest.mockResolvedValue(new Uint8Array([1, 171]).buffer);
  decode.mockResolvedValue({ width: 20, height: 10 });
  setCrypto({ digest });
  Object.defineProperty(globalThis, 'createImageBitmap', {
    configurable: true,
    value: (file: File) =>
      decode(file).then((bitmap) => ({ ...bitmap, close })),
  });
  jest
    .spyOn(HTMLCanvasElement.prototype, 'getContext')
    .mockImplementation(() => null);
});

it('크기가 같은 파일만 해시를 낸다', async () => {
  const prints = await readPhotoPrints(['ab', 'cd', 'efg'].map(fileOf), signal);

  expect(prints.map(({ hash }) => hash)).toEqual(['01ab', '01ab', null]);
  expect(digest).toHaveBeenCalledWith('SHA-256', expect.anything());
});

it('해시를 낼 수 없는 브라우저에서는 그 단계만 건너뛴다', async () => {
  setCrypto(undefined);

  const prints = await readPhotoPrints(['ab', 'cd'].map(fileOf), signal);

  expect(prints.map(({ hash, width }) => [hash, width])).toEqual([
    [null, 20],
    [null, 20],
  ]);
});

it('풀 수 없는 사진이 있어도 나머지를 읽는다', async () => {
  decode.mockRejectedValueOnce(new Error('broken'));

  const prints = await readPhotoPrints(['a', 'bc'].map(fileOf), signal);

  expect(prints[0]).toMatchObject({ width: 0, cells: null });
  expect(prints[1]).toMatchObject({ width: 20, height: 10 });
  expect(close).toHaveBeenCalledTimes(1);
});

it('한 장씩 풀고, 그만두면 남은 사진을 풀지 않는다', async () => {
  decode.mockImplementation(() => {
    controller.abort();

    return Promise.resolve({ width: 20, height: 10 });
  });

  await expect(
    readPhotoPrints(['a', 'bc', 'def'].map(fileOf), signal)
  ).rejects.toThrow('aborted');
  expect(decode).toHaveBeenCalledTimes(1);
});
