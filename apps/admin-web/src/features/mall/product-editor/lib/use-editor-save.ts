'use client';

import {
  useCallback,
  useEffect,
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
import type { HeldInput, StepAccess } from './save-plan';
import { createSaveQueue, type SaveState } from './save-queue';

type EditorSaveInput = Pick<
  EditorSaverInput,
  'masterId' | 'loaded' | 'getForm' | 'updateForm' | 'dropGone'
> & { versionId: string };

type EditorSave = {
  state: SaveState;
  schedule: () => void;
  flush: () => Promise<void>;
  getHeld: () => HeldInput[];
};

function toAccess(state: CanState): StepAccess {
  if (state.status !== 'ready') {
    return 'unknown';
  }

  return state.allowed ? 'allowed' : 'denied';
}

export function useEditorSave(input: EditorSaveInput): EditorSave {
  const { mutateAsync: updateVersion } = useUpdateMasterVersion();
  const { mutateAsync: updateVariants } = useBulkUpdateDraftVariants();
  const { mutateAsync: replaceRules } = useReplaceVersionPricingRules();
  const { mutateAsync: saveMatchings } = useBulkUpsertVariantMatching();
  const access = {
    version: toAccess(
      useCanRun(useUpdateMasterVersion, useBulkUpdateDraftVariants)
    ),
    prices: toAccess(useCanRun(useReplaceVersionPricingRules)),
    matching: toAccess(useCanRun(useBulkUpsertVariantMatching)),
  };
  const latest = useRef({ input, access });

  useLayoutEffect(() => {
    latest.current = { input, access };
  });

  const [{ queue, saver, hasHeld }] = useState(() => {
    const { masterId, versionId, loaded } = input;
    const saver = createEditorSaver({
      masterId,
      loaded,
      getForm: () => latest.current.input.getForm(),
      updateForm: (update) => latest.current.input.updateForm(update),
      dropGone: (keptKeys) => latest.current.input.dropGone(keptKeys),
      accessOf: (step) => latest.current.access[step],
      api: {
        readVersion: () => products.versions.getById(masterId, versionId),
        readRules: () => products.pricing.versions.getRules(versionId),
        updateVersion: (dto) => updateVersion({ masterId, versionId, dto }),
        updateStatuses: (updates) =>
          updateVariants({ masterId, versionId, dto: { updates } }),
        replaceRules: (dto) => replaceRules({ masterId, versionId, dto }),
        saveMatchings: (items) => saveMatchings({ items }),
      },
    });

    let held = false;
    const queue = createSaveQueue(async () => {
      await saver.save();
      held = saver.getHeld().length > 0;
    });

    return { saver, queue, hasHeld: () => held };
  });

  const getState = useCallback((): SaveState => {
    const state = queue.getState();

    return state === 'saved' && hasHeld() ? 'idle' : state;
  }, [queue, hasHeld]);
  const state = useSyncExternalStore(queue.subscribe, getState, getState);

  const flush = useCallback(async () => {
    await queue.flush();

    if (saver.getHeld().length > 0) {
      throw new Error('아직 저장하지 못한 내용이 있어요.');
    }
  }, [queue, saver]);

  const confirmed = Object.values(access).every((step) => step !== 'unknown');

  useEffect(() => {
    if (confirmed && ['saving', 'saved'].includes(queue.getState())) {
      queue.schedule();
    }
  }, [confirmed, queue]);

  return { state, schedule: queue.schedule, flush, getHeld: saver.getHeld };
}
