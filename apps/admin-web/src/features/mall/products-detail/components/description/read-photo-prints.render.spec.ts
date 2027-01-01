/** @jest-environment jsdom */

import { readPhotoPrints } from './read-photo-prints';

const digest = jest.fn<Promise<ArrayBuffer>, [string, ArrayBuffer]>();
const decode = jest.fn<Promise<{ width: number; height: number }>, [File]>();
const close = jest.fn();

function fileOf(text: string): File {
  const file = new File([text], 'x');
  const bytes = Uint8Array.from(text, (letter) => letter.charCodeAt(0));

  Object.defineProperty(file, 'arrayBuffer', {
    value: () => Promise.resolve(bytes.buffer),
  });
  Object.defineProperty(file, 'slice', {
    value: (start: number, end: number) => ({
      arrayBuffer: () => Promise.resolve(bytes.slice(start, end).buffer),
    }),
  });

  return file;
}

const webpOf = (chunk: string, flags: number) =>
  `RIFF0000WEBP${chunk}0000${String.fromCharCode(flags)}`;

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

it('움직이는 사진은 그림으로 비교하지 않고 파일로만 비교한다', async () => {
  const prints = await readPhotoPrints(
    [
      'GIF89a',
      'GIF87a',
      webpOf('VP8X', 0x12),
      webpOf('VP8X', 0x10),
      webpOf('VP8 ', 0x02),
    ].map(fileOf),
    signal
  );

  expect(prints.map(({ width }) => width)).toEqual([0, 0, 0, 20, 20]);
  expect(prints[0].hash).toBe('01ab');
  expect(decode).toHaveBeenCalledTimes(2);
});

it('해시를 내는 동안 그만두면 사진을 풀지 않는다', async () => {
  digest.mockImplementation(() => {
    controller.abort();

    return Promise.resolve(new Uint8Array([1]).buffer);
  });

  await expect(
    readPhotoPrints(['ab', 'cd'].map(fileOf), signal)
  ).rejects.toThrow('aborted');
  expect(decode).not.toHaveBeenCalled();
});

it('사진을 푸는 동안 그만두면 그리지 않고 푼 사진을 닫는다', async () => {
  const draw = jest.spyOn(HTMLCanvasElement.prototype, 'getContext');
  decode.mockImplementation(() => {
    controller.abort();

    return Promise.resolve({ width: 20, height: 10 });
  });

  await expect(readPhotoPrints([fileOf('ab')], signal)).rejects.toThrow(
    'aborted'
  );
  expect(draw).not.toHaveBeenCalled();
  expect(close).toHaveBeenCalledTimes(1);
});

it('사진과 사진 사이에 화면이 움직일 틈을 준다', async () => {
  let decodedAtTurn = 0;
  setTimeout(() => {
    decodedAtTurn = decode.mock.calls.length;
  }, 0);
  await readPhotoPrints(['a', 'bc', 'def', 'ghij'].map(fileOf), signal);

  expect([1, 2, 3]).toContain(decodedAtTurn);
});
