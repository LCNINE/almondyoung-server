/** @jest-environment jsdom */

import type { ReactNode } from 'react';
import { renderHook } from '@testing-library/react';
import { uploadFileToFileService } from './upload.client';
import { UploadGateContext, useUploadFile } from './use-upload-file';

jest.mock('./upload.client', () => ({ uploadFileToFileService: jest.fn() }));

const file = new File(['x'], 'a.png');
const options = { contextId: 'product-image' };

const send = <T,>(request: () => Promise<T>) => request();

function setup(prepare: () => Promise<void>) {
  const { result } = renderHook(() => useUploadFile(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <UploadGateContext.Provider value={{ prepare, send }}>
        {children}
      </UploadGateContext.Provider>
    ),
  });

  return result.current;
}

beforeEach(() => jest.clearAllMocks());

it('먼저 할 일이 끝난 뒤에 파일을 올린다', async () => {
  let finish: () => void = () => undefined;
  const uploading = setup(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      })
  )(file, options);
  await Promise.resolve();
  expect(uploadFileToFileService).not.toHaveBeenCalled();

  finish();
  await uploading;

  expect(uploadFileToFileService).toHaveBeenCalledWith(file, {
    ...options,
    send,
  });
});

it('편집기 밖에서는 받은 그대로 올린다', async () => {
  const { result } = renderHook(() => useUploadFile());
  await result.current(file, options);

  expect(uploadFileToFileService).toHaveBeenCalledWith(file, options);
});

it('먼저 할 일이 실패하면 올리지 않고 그 이유로 실패한다', async () => {
  const upload = setup(() => Promise.reject(new Error('준비하지 못했어요')));

  await expect(upload(file, options)).rejects.toThrow('준비하지 못했어요');
  expect(uploadFileToFileService).not.toHaveBeenCalled();
});
