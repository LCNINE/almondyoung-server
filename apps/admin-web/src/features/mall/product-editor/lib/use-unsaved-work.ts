'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import type { ReportWork, WorkState } from '../../use-report-work';

export type WorkKey =
  | 'photos'
  | 'options'
  | 'optionPhotos'
  | 'stock'
  | 'description'
  | 'discount'
  | 'addons';

export type UnsettledWork = { key: WorkKey; work: WorkState };

const KEYS: WorkKey[] = [
  'photos',
  'options',
  'optionPhotos',
  'stock',
  'description',
  'discount',
  'addons',
];

const SETTLED: Record<WorkKey, WorkState> = {
  photos: 'settled',
  options: 'settled',
  optionPhotos: 'settled',
  stock: 'settled',
  description: 'settled',
  discount: 'settled',
  addons: 'settled',
};

function listUnsettled(works: Record<WorkKey, WorkState>): UnsettledWork[] {
  return KEYS.map((key) => ({ key, work: works[key] })).filter(
    ({ work }) => work !== 'settled'
  );
}

export function useUnsavedWork() {
  const latest = useRef(SETTLED);
  const [works, setWorks] = useState(SETTLED);

  const reporters = useMemo((): Record<WorkKey, ReportWork> => {
    const reporterOf =
      (key: WorkKey): ReportWork =>
      (work) => {
        latest.current = { ...latest.current, [key]: work };
        setWorks(latest.current);
      };

    return {
      photos: reporterOf('photos'),
      options: reporterOf('options'),
      optionPhotos: reporterOf('optionPhotos'),
      stock: reporterOf('stock'),
      description: reporterOf('description'),
      discount: reporterOf('discount'),
      addons: reporterOf('addons'),
    };
  }, []);
  const getUnsettled = useCallback(() => listUnsettled(latest.current), []);

  return { unsettled: listUnsettled(works), getUnsettled, reporters };
}
