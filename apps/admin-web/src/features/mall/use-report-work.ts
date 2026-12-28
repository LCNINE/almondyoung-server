'use client';

import { useLayoutEffect } from 'react';

export type WorkState = 'settled' | 'unsaved' | 'saving' | 'failed';

export type ReportWork = (work: WorkState) => void;

export type SaveWith = (save: () => Promise<unknown>) => Promise<unknown>;

export function useReportWork(
  onWorkChange: ReportWork | undefined,
  work: WorkState
) {
  useLayoutEffect(() => {
    onWorkChange?.(work);
  }, [onWorkChange, work]);

  useLayoutEffect(() => () => onWorkChange?.('settled'), [onWorkChange]);
}
