'use client';

import {
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react';
import { useCanRun } from '@/hooks/use-permission';
import { products } from '@/lib/api/domains';
import type { CanState } from '@/lib/auth/permission-check';
import { useBulkUpsertVariantMatching } from '@/lib/services/matching/mutations';
import {
  useBulkUpdateDraftVariants,
  useReplaceVersionPricingRules,
  useUpdateMasterVersion,
} from '@/lib/services/products/mutations';
import { createEditorSaver, type EditorSaverInput } from './editor-saver';
import { createSaveQueue, type SaveState } from './save-queue';

type EditorSaveInput = Pick<
  EditorSaverInput,
  'masterId' | 'loaded' | 'getForm' | 'updateForm'
> & { versionId: string };

type EditorSave = {
  state: SaveState;
  schedule: () => void;
  flush: () => Promise<void>;
};

function isAllowed(state: CanState): boolean {
  return state.status !== 'ready' || state.allowed;
}

export function useEditorSave(input: EditorSaveInput): EditorSave {
  const { mutateAsync: updateVersion } = useUpdateMasterVersion();
  const { mutateAsync: updateVariants } = useBulkUpdateDraftVariants();
  const { mutateAsync: replaceRules } = useReplaceVersionPricingRules();
  const { mutateAsync: saveMatchings } = useBulkUpsertVariantMatching();
  const allowed = {
    version: isAllowed(
      useCanRun(useUpdateMasterVersion, useBulkUpdateDraftVariants)
    ),
    prices: isAllowed(useCanRun(useReplaceVersionPricingRules)),
    matching: isAllowed(useCanRun(useBulkUpsertVariantMatching)),
  };
  const latest = useRef({ input, allowed });

  useLayoutEffect(() => {
    latest.current = { input, allowed };
  });

  const [{ queue, saver }] = useState(() => {
    const { masterId, versionId, loaded } = input;
    const saver = createEditorSaver({
      masterId,
      loaded,
      getForm: () => latest.current.input.getForm(),
      updateForm: (update) => latest.current.input.updateForm(update),
      canSend: (step) => latest.current.allowed[step],
      api: {
        readVersion: () => products.versions.getById(masterId, versionId),
        updateVersion: (dto) => updateVersion({ masterId, versionId, dto }),
        updateStatuses: (updates) =>
          updateVariants({ masterId, versionId, dto: { updates } }),
        replaceRules: (dto) => replaceRules({ masterId, versionId, dto }),
        saveMatchings: (items) => saveMatchings({ items }),
      },
    });

    return { saver, queue: createSaveQueue(saver.save) };
  });

  const getState = useCallback((): SaveState => {
    const state = queue.getState();

    return state === 'saved' && saver.hasHeld() ? 'idle' : state;
  }, [queue, saver]);
  const state = useSyncExternalStore(queue.subscribe, getState, getState);

  const flush = useCallback(async () => {
    await queue.flush();

    if (saver.hasHeld()) {
      throw new Error('아직 채우지 않은 칸이 있어요.');
    }
  }, [queue, saver]);

  return { state, schedule: queue.schedule, flush };
}
