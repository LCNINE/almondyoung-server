'use client';

import { createContext, useContext } from 'react';
import { uploadFileToFileService } from './upload.client';

export type UploadGate = {
  prepare: () => Promise<void>;
  send: <T>(request: () => Promise<T>) => Promise<T>;
};

export const UploadGateContext = createContext<UploadGate | null>(null);

export type UploadFile = typeof uploadFileToFileService;

export function useUploadFile(): UploadFile {
  const gate = useContext(UploadGateContext);

  return async (file, options) => {
    if (!gate) {
      return uploadFileToFileService(file, options);
    }

    await gate.prepare();

    return uploadFileToFileService(file, { ...options, send: gate.send });
  };
}
