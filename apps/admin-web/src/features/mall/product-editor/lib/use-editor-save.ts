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
import { useMe } from '@/lib/services/auth/queries';
import { useBulkUpsertVariantMatching } from '@/lib/services/matching/mutations';
import {
  useBulkUpdateDraftVariants,
  useCreateMasterDraftVersion,
  useDeleteDraftProductVersion,
  useReplaceVersionPricingRules,
  useTakeOverDraftVersion,
  useUpdateMasterVersion,
} from '@/lib/services/products/mutations';
import type { ReportWork, SaveWith } from '../../use-report-work';
import type { EditorRow } from '../model/editor-row';
import { findNewDraft } from '../model/editor-screen';
import {
  BLOCK_REASONS,
  NOT_READY,
  createEditorSaver,
  type ContentChange,
  type DraftLeft,
  type EditorSaverInput,
  type NewSkuResult,
  type StoredStock,
  type ViewOnly,
  type WriteBlock,
} from './editor-saver';
import { findTakenNames } from './find-skus';
import { readMatchings } from './load-editor';
import type {
  HeldChoice,
  HeldChoices,
  HeldInput,
  NewSkuRequest,
  HeldStockPlan,
  LoadedVersion,
  OptionConflict,
  StepAccess,
} from './save-plan';
import { WriteBlocked, trackWrite } from './open-writes';
import { readExtras } from './read-extras';
import { removeDraft } from './remove-draft';
import { createSaveQueue, type SaveState } from './save-queue';

type EditorSaveInput = Pick<
  EditorSaverInput,
  'masterId' | 'loaded' | 'getForm' | 'updateForm' | 'markGone'
> & {
  versionId: string;
  viewOnly: ViewOnly | null;
  reportNewSkus: ReportWork;
  onDraft?: (versionId: string) => void;
};

export type CreateSkusResult =
  | NewSkuResult
  | { status: 'notSaved'; held: HeldInput | null };

type EditorSave = {
  state: SaveState;
  schedule: () => void;
  flush: () => Promise<void>;
  getHeld: () => HeldInput[];
  createSkus: (requests: NewSkuRequest[]) => Promise<CreateSkusResult>;
  recheckSkus: () => Promise<NewSkuResult | null>;
  getUnknownRows: () => ReadonlySet<string>;
  retry: () => Promise<void>;
  prepare: () => Promise<void>;
  sendWrite: SaveWith;
  sendOverOwner: SaveWith;
  isReady: () => boolean;
  getContentChange: () => ContentChange | null;
  getDraftLeft: () => DraftLeft | null;
  getDraftError: () => unknown;
  block: WriteBlock | null;
  getBlock: () => WriteBlock | null;
  getOwnerId: () => string | null | undefined;
  getLive: () => LoadedVersion | undefined;
  getRules: () => LoadedVersion['rules'];
  getLinkConflicts: () => OptionConflict[];
  chooseLinks: (variantId: string, choice: HeldChoice) => Promise<void>;
  hasHeldStock: () => boolean;
  arePicksLinked: (skuIdByRowKey: ReadonlyMap<string, string>) => boolean;
  countHeld: (rows?: EditorRow[]) => number;
  readStock: () => Promise<StoredStock>;
  planHeldStock: () => Promise<HeldStockPlan>;
  chooseHeldStock: (choices: HeldChoices) => Promise<void>;
  reportRefusal: (error: unknown) => void;
  settleHeldStock: () => void;
};

function toAccess(state: CanState): StepAccess {
  if (state.status !== 'ready') {
    return 'unknown';
  }

  return state.allowed ? 'allowed' : 'denied';
}

export function useEditorSave(input: EditorSaveInput): EditorSave {
  const { mutateAsync: createDraftVersion } = useCreateMasterDraftVersion();
  const { mutateAsync: deleteDraft } = useDeleteDraftProductVersion();
  const { mutateAsync: takeOver } = useTakeOverDraftVersion();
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
  const { data: me } = useMe();
  const latest = useRef({ input, access, userId: me?.id });

  useLayoutEffect(() => {
    latest.current = { input, access, userId: me?.id };
  });

  const [session] = useState(() => {
    const { masterId, loaded } = input;
    let { versionId } = input;
    let ownerId: string | null | undefined = loaded.version.draftOwnerId;

    function openDraft(id: string, owner: string | undefined) {
      versionId = id;
      ownerId = owner;
      latest.current.input.onDraft?.(id);
    }

    const saver = createEditorSaver({
      masterId,
      loaded,
      getForm: () => latest.current.input.getForm(),
      updateForm: (update) => latest.current.input.updateForm(update),
      markGone: () => latest.current.input.markGone(),
      accessOf: (step) => latest.current.access[step],
      getViewOnly: () => latest.current.input.viewOnly,
      api: {
        createDraft: async () => {
          const { id, draftOwnerId } = await sendStep(() =>
            createDraftVersion({
              masterId,
              dto: { parentVersionId: loaded.version.id, copyMappings: true },
            })
          );

          if (!id) {
            throw new Error('created draft has no id');
          }

          openDraft(id, draftOwnerId ?? latest.current.userId);
        },
        claimDraft: async () => {
          const taken = await sendStep(() =>
            takeOver({ masterId, versionId, expectedOwnerId: null })
          );
          ownerId = taken.draftOwnerId;
        },
        removeDraft: () =>
          removeDraft({ masterId, versionId, ownerId }, (draft) =>
            sendStep(() => deleteDraft(draft))
          ),
        readExtras: (id = versionId) => readExtras(masterId, id),
        adoptDraft: async () => {
          const { userId } = latest.current;

          if (!userId) {
            throw new Error('the draft owner is unknown');
          }

          const id = findNewDraft(
            await products.versions.listByMaster(masterId),
            {
              knownIds: loaded.drafts?.map((draft) => draft.id) ?? [],
              userId,
              parentId: loaded.version.id,
            }
          );

          if (id) {
            openDraft(id, userId);
          }

          return id !== null;
        },
        readVersion: (id = versionId) =>
          products.versions.getById(masterId, id),
        readRules: (id = versionId) => products.pricing.versions.getRules(id),
        updateVersion: (dto) =>
          sendStep(() => updateVersion({ masterId, versionId, dto })),
        updateStatuses: (updates) =>
          sendStep(() =>
            updateVariants({ masterId, versionId, dto: { updates } })
          ),
        replaceRules: (dto) =>
          sendStep(() => replaceRules({ masterId, versionId, dto })),
        saveMatchings: (items, newStocks) =>
          newStocks
            ? sendWrite(() => saveMatchings({ items, newStocks }))
            : sendStep(() => saveMatchings({ items })),
        readMatchings,
        findTakenNames,
      },
    });

    const sendStep: SaveWith = (request) =>
      trackWrite(masterId, saver.assertWritable, request);

    const sendWrite: SaveWith = (request) =>
      trackWrite(masterId, () => assertSendable(), request);

    const sendOverOwner: SaveWith = (request) =>
      trackWrite(
        masterId,
        () => assertSendable(['othersDraft', 'takenOver']),
        request
      );

    function assertSendable(passes?: WriteBlock[]) {
      queue.assertOpen();
      saver.assertWritable(passes);
    }

    let held = false;

    function reportNewSkus() {
      held = saver.getHeld().length > 0;
      latest.current.input.reportNewSkus(
        saver.getUnknownRows().size > 0 ? 'failed' : 'settled'
      );
    }

    const queue = createSaveQueue(async () => {
      const isUnfinished = await sendWrite(saver.save);
      held = saver.getHeld().length > 0;

      if (isUnfinished) {
        queue.schedule();
      }
    });

    async function prepare() {
      saver.assertWritable();

      if (saver.isReady()) {
        return;
      }

      saver.requireDraft();
      queue.schedule();
      const cause: unknown = await queue.flush().catch((error) => error);

      if (!saver.isReady()) {
        throw new Error(NOT_READY, { cause });
      }

      saver.assertWritable();
    }

    async function saveLinks<T extends NewSkuResult | null>(
      creating: Promise<T>
    ): Promise<T> {
      const result = await creating;

      if (result?.status === 'created' || result?.status === 'partial') {
        queue.schedule();
      }

      return result;
    }

    async function recheckSkus(): Promise<NewSkuResult | null> {
      latest.current.input.reportNewSkus('saving');

      try {
        return await saveLinks(sendWrite(saver.recheckSkus));
      } catch (error) {
        if (error instanceof WriteBlocked) {
          return { status: 'refused', reason: error.message };
        }

        throw error;
      } finally {
        reportNewSkus();
      }
    }

    async function createSkus(
      requests: NewSkuRequest[]
    ): Promise<CreateSkusResult> {
      const known =
        saver.getUnknownRows().size > 0 ? await recheckSkus() : null;

      if (known) {
        return known;
      }

      latest.current.input.reportNewSkus('saving');

      try {
        await prepare();

        return await queue.runAlone(async (): Promise<CreateSkusResult> => {
          const [reason] = saver.getHeld();

          try {
            return reason
              ? { status: 'notSaved', held: reason }
              : await saveLinks(sendWrite(() => saver.createSkus(requests)));
          } finally {
            reportNewSkus();
          }
        });
      } catch {
        reportNewSkus();
        const block = saver.getBlock();

        return block
          ? { status: 'refused', reason: BLOCK_REASONS[block] }
          : { status: 'notSaved', held: null };
      }
    }

    return {
      saver,
      queue,
      hasHeld: () => held,
      getOwnerId: () => ownerId,
      prepare,
      sendWrite,
      sendOverOwner,
      createSkus,
      recheckSkus,
    };
  });

  const {
    queue,
    saver,
    hasHeld,
    getOwnerId,
    prepare,
    sendWrite,
    sendOverOwner,
    createSkus,
    recheckSkus,
  } = session;

  const getState = useCallback((): SaveState => {
    const state = queue.getState();

    return state === 'saved' && hasHeld() ? 'idle' : state;
  }, [queue, hasHeld]);
  const state = useSyncExternalStore(queue.subscribe, getState, getState);

  const flush = useCallback(async () => {
    await queue.flush();
    saver.assertWritable();

    if (saver.getHeld().length > 0) {
      throw new Error('아직 저장하지 못한 내용이 있어요.');
    }
  }, [queue, saver]);

  const retry = useCallback(() => {
    saver.allowDraft();

    return flush();
  }, [flush, saver]);

  const reportRefusal = useCallback(
    (error: unknown) => {
      if (saver.noteRefusal(error)) {
        queue.schedule();
      }
    },
    [queue, saver]
  );

  const chooseLinks = useCallback(
    (variantId: string, choice: HeldChoice) =>
      queue.runBetween(() => saver.chooseLinks(variantId, choice)),
    [queue, saver]
  );

  const chooseHeldStock = useCallback(
    (choices: HeldChoices) =>
      queue.runBetween(() => saver.chooseHeldStock(choices)),
    [queue, saver]
  );

  useLayoutEffect(() => {
    queue.open();

    return queue.close;
  }, [queue]);

  const confirmed = Object.values(access).every((step) => step !== 'unknown');
  const accessKey = Object.values(access).join();

  useEffect(() => {
    if (confirmed && ['saving', 'saved'].includes(queue.getState())) {
      queue.schedule();
    }
  }, [confirmed, accessKey, queue]);

  return {
    state,
    schedule: queue.schedule,
    flush,
    getHeld: saver.getHeld,
    createSkus,
    recheckSkus,
    getUnknownRows: saver.getUnknownRows,
    retry,
    prepare,
    sendWrite,
    sendOverOwner,
    isReady: saver.isReady,
    getContentChange: saver.getContentChange,
    getDraftLeft: saver.getDraftLeft,
    getDraftError: saver.getDraftError,
    block: saver.getBlock(input.viewOnly),
    getBlock: saver.getBlock,
    getOwnerId,
    getLive: saver.getLive,
    getRules: saver.getRules,
    getLinkConflicts: saver.getLinkConflicts,
    chooseLinks,
    hasHeldStock: saver.hasHeldStock,
    arePicksLinked: saver.arePicksLinked,
    countHeld: saver.countHeld,
    readStock: saver.readStock,
    planHeldStock: saver.planHeldStock,
    chooseHeldStock,
    reportRefusal,
    settleHeldStock: saver.settleHeldStock,
  };
}
