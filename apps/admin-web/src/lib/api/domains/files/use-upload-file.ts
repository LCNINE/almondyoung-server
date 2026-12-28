'use client';

import { createContext, useContext } from 'react';
import { uploadFileToFileService } from './upload.client';

export const BeforeUploadContext = createContext<() => Promise<void>>(() =>
  Promise.resolve()
);

export type UploadFile = typeof uploadFileToFileService;

export function useUploadFile(): UploadFile {
  const beforeUpload = useContext(BeforeUploadContext);

  return async (...args) => {
    await beforeUpload();

    return uploadFileToFileService(...args);
  };
}
