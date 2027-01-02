'use client';

import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ContextType,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
import {
  PermissionReadOnlyContext,
  usePermissionReadOnly,
} from '@/components/auth/permission-read-only-context';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  UploadGateContext,
  type UploadGate,
} from '@/lib/api/domains/files/use-upload-file';
import { navigateTo } from '@/lib/navigation-guard';
import { useMe } from '@/lib/services/auth/queries';
import { useStaffNames } from '@/lib/services/users/queries';
import { useCreateSku } from '@/lib/services/inventory/mutations';
import { useBulkUpsertVariantMatching } from '@/lib/services/matching/mutations';
import {
  useDeleteDraftProductVersion,
  usePublishProductVersion,
  useReplaceVersionPricingRules,
  useUpdateMasterVersion,
} from '@/lib/services/products/mutations';
import { ProductDescriptionCard } from '../../products-detail/components/description';
import {
  toProductInfoDraft,
  toTypedInfoText,
} from '../../products-detail/components/description/product-info-fill';
import {
  addSeoKeywords,
  type BasicInformationFormValues,
} from '../../products-detail/components/general/basic-information-model';
import { BulkSessionNotice } from '../../products-detail/components/version-lifecycle-actions/bulk-session-notice';
import {
  formatVersionLifecycleError,
  type VersionLifecycleError,
} from '../../products-detail/components/version-lifecycle-actions/version-lifecycle-actions-model';
import { ApplyDialog } from '../components/apply-dialog';
import {
  CategoryPicker,
  type CategoryChoice,
} from '../components/category-picker';
import { CheckField } from '../components/check-field';
import { EditorCard, RequiredMark } from '../components/editor-card';
import { EditorHeader, HELD_REASONS } from '../components/editor-header';
import { LeaveDialog } from '../components/leave-dialog';
import {
  AppliedElsewhereNotice,
  LiveNotice,
  OpenElsewhereNotice,
  OptionsChangedNotice,
  TakenOverNotice,
} from '../components/live-notice';
import type { ReportWork, SaveWith } from '../../use-report-work';
import {
  ADDONS_ID,
  DISCOUNT_ID,
  MoreSettings,
} from '../components/more-settings';
import { OldValue } from '../components/old-value';
import { OptionGroups, UNADDED_ID } from '../components/option-groups';
import { OPTION_PHOTOS_ID } from '../components/option-photos';
import {
  OptionTable,
  type OptionTableHandle,
} from '../components/option-table';
import { ProductPhotos } from '../components/product-photos';
import { RemainingList } from '../components/remaining-list';
import { ShippingSection } from '../components/shipping-section';
import { StartDialog } from '../components/start-dialog';
import { scrollBehavior } from '../lib/drag-motion';
import {
  BLOCK_REASONS,
  isTakenOverError,
  readRefusal,
} from '../lib/editor-saver';
import { readStartConflict } from '../lib/apply-refusals';
import { HoldReopenContext, useReopenHolds } from '../lib/hold-reopen';
import { removeDraft } from '../lib/remove-draft';
import {
  hasUnsavedPrice,
  type HeldChoice,
  type LoadedEditor,
} from '../lib/save-plan';
import { useApply } from '../lib/use-apply';
import { useEditorDraft } from '../lib/use-editor-draft';
import { useEditorSeed } from '../lib/use-editor-seed';
import { useEditorSave } from '../lib/use-editor-save';
import { useLeaveGuard } from '../lib/use-leave-guard';
import { useUnsavedWork, type WorkKey } from '../lib/use-unsaved-work';
import {
  findOldRows,
  hasTablePrices,
  withRulePrices,
} from '../model/editor-diff';
import { toEditorDraft, type EditorDraft } from '../model/editor-draft';
import type { EditorRow } from '../model/editor-row';
import { isOthersDraft } from '../model/editor-screen';
import type { Options } from '../model/option-edits';
import { getRemaining, type RemainingKey } from '../model/remaining';
import { readPriceAccess, readStockAccess } from '../model/table-access';

const PRODUCT_LIST = '/mall/products-list';
const OPTIONS_LOCKED =
  '고른 값을 저장하는 중이라서 바꾸지 않았어요. 잠시 뒤 다시 해 주세요.';
const DRAFT_LEFT =
  '방금 만든 드래프트가 남아 있어요. 고친 내용은 들어 있지 않아요. 다시 연 화면 위쪽의 쓰던 드래프트나 버전 보기에서 찾을 수 있어요.';
const NOT_REMOVED =
  '드래프트를 준비하지 못해서 지우지 않았어요. 다시 눌러 주세요.';
const DIGITAL_BLOCKED =
  '바꾼 재고 연결과 판매 방식을 쇼핑몰에 반영하거나 원래대로 되돌린 뒤에 고를 수 있어요.';

const FIELD_IDS: Record<RemainingKey | WorkKey, string> = {
  name: 'editor-name',
  category: 'editor-category',
  photos: 'editor-photos',
  options: UNADDED_ID,
  optionPhotos: OPTION_PHOTOS_ID,
  price: 'editor-options',
  stock: 'editor-options',
  description: 'editor-description',
  discount: DISCOUNT_ID,
  addons: ADDONS_ID,
};

function toCategoryChoice(info: BasicInformationFormValues): CategoryChoice {
  return { ids: info.categoryIds, primaryId: info.primaryCategoryId };
}

function EditorScope({
  viewOnlyReason,
  uploadGate,
  holdReopen,
  children,
}: {
  viewOnlyReason: string | null;
  uploadGate: UploadGate;
  holdReopen: ContextType<typeof HoldReopenContext>;
  children: ReactNode;
}) {
  const inherited = usePermissionReadOnly();

  return (
    <PermissionReadOnlyContext.Provider value={viewOnlyReason ?? inherited}>
      <UploadGateContext.Provider value={uploadGate}>
        <HoldReopenContext.Provider value={holdReopen}>
          {children}
        </HoldReopenContext.Provider>
      </UploadGateContext.Provider>
    </PermissionReadOnlyContext.Provider>
  );
}

function explainParts(
  { canPrice, canLink }: { canPrice: boolean; canLink: boolean },
  isWritable: boolean,
  isOnSale: boolean
): string | null {
  const stock = '재고 연결과 판매 방식';
  const parts = [
    ...(canPrice ? ['가격'] : []),
    ...(canLink ? [isWritable && isOnSale ? `새 옵션의 ${stock}` : stock] : []),
  ].join(', ');

  if (!parts) {
    return null;
  }

  return isWritable
    ? `${parts}은 여기서 고칠 수 있어요.`
    : `상품을 고칠 권한이 없어서 지금은 ${parts}도 저장할 수 없어요.`;
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success('쓴 내용을 복사했어요.');
  } catch {
    toast.error('복사하지 못했어요. 다시 눌러 주세요.');
  }
}

function goToField(key: RemainingKey | WorkKey) {
  const field =
    key === 'options'
      ? document.querySelector<HTMLElement>(`[id^="${UNADDED_ID}-"]`)
      : document.getElementById(FIELD_IDS[key]);
  let fold = field?.closest('details');

  while (fold) {
    fold.open = true;
    fold = fold.parentElement?.closest('details');
  }

  const isTall = (field?.offsetHeight ?? 0) > window.innerHeight / 2;

  field?.scrollIntoView({
    behavior: scrollBehavior(),
    block: isTall ? 'start' : 'center',
  });
  field?.focus({ preventScroll: true });
}

export function ProductEditor({
  loaded,
  isOpenElsewhere = false,
  onReopen,
  onDraft,
}: {
  loaded: LoadedEditor;
  isOpenElsewhere?: boolean;
  onReopen: (versionId: string | null) => void;
  onDraft?: (versionId: string) => void;
}) {
  const { version, live } = loaded;
  const { masterId } = version;
  const [versionId, setVersionId] = useState(version.id);
  const latestId = useRef(version.id);
  const isMounted = useRef(false);
  const hasDraft = versionId !== live?.version.id;
  const router = useRouter();
  const { blockedReason } = usePermissionCheck();
  const publish = usePublishProductVersion();
  const deleteDraft = useDeleteDraftProductVersion();
  const { draft, update, getDraft, getForm, updateForm, markGone } =
    useEditorDraft(loaded);
  const { unsettled, getUnsettled, reporters } = useUnsavedWork();
  const { data: me } = useMe();
  const othersDraft = isOthersDraft(version, me?.id) ? 'othersDraft' : null;
  const viewOnly = isOpenElsewhere ? 'otherTab' : othersDraft;
  const {
    state,
    schedule,
    flush,
    getHeld,
    createSkus,
    recheckSkus,
    getUnknownRows,
    retry,
    prepare,
    sendWrite,
    sendOverOwner,
    isReady,
    getContentChange,
    isDraftLeft,
    getDraftError,
    block,
    getBlock,
    getOwnerId,
    getLive,
    getRules,
    getLinkConflicts,
    chooseLinks,
    hasHeldStock,
    arePicksLinked,
    countHeld,
    readStock,
    planHeldStock,
    chooseHeldStock,
    reportRefusal,
    settleHeldStock,
  } = useEditorSave({
    masterId,
    versionId,
    loaded,
    viewOnly,
    getForm,
    updateForm,
    markGone,
    reportNewSkus: reporters.stock,
    onDraft: (id) => {
      latestId.current = id;

      if (isMounted.current) {
        setVersionId(id);
        onDraft?.(id);
      }
    },
  });
  const descriptionRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<OptionTableHandle>(null);
  const isChoosing = useRef(false);
  const [waitingId, setWaitingId] = useState<string | null>(null);
  const uploading = unsettled.some(({ key }) => key === 'photos');
  const [startOpen, setStartOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<VersionLifecycleError | null>(
    null
  );
  const [deleteOpen, setDeleteOpen] = useState(false);
  const viewOnlyReason = block && BLOCK_REASONS[block];
  const isViewOnly = block !== null && block === viewOnly;
  const isStopped = block !== null && !isViewOnly;
  const isOthers = me !== undefined && block === 'othersDraft';
  const staffNames = useStaffNames(
    isOthers && version.draftOwnerId ? [version.draftOwnerId] : []
  );
  const staffName = staffNames.data?.get(version.draftOwnerId ?? '');
  const isOwnerUnknown = isOthers && !staffNames.data;
  const hasNameFailed =
    isOwnerUnknown && staffNames.isError && !staffNames.isFetching;
  const isCanceling = live !== undefined && !isOthers;
  const held = getHeld();
  const isStockHeld = hasHeldStock();
  const apply = useApply({
    loaded,
    versionId,
    getVersionId: () => latestId.current,
    getOwnerId,
    getRules,
    getDraft,
    sendWrite,
    flush,
    explainUnsaved,
    isUnsettled: () => getUnsettled().length > 0,
    readStock,
    hasHeldStock,
    planHeldStock,
    chooseHeldStock,
    settleHeldStock,
    reportRefusal,
    onApplied: () => {
      toast.success('쇼핑몰에 반영했어요.');
      reopen(null);
    },
  });
  const isApplying =
    apply.isInDoubt || apply.ended !== null || apply.isPublishing;
  const guard = useLeaveGuard(
    unsettled.length > 0 ||
      state === 'saving' ||
      state === 'error' ||
      held.length > 0 ||
      isStockHeld ||
      isApplying ||
      starting,
    PRODUCT_LIST
  );
  const { info } = draft;
  const rules = getRules();
  const items = getRemaining(draft, { ...loaded, rules });
  const readOnlyReason =
    viewOnlyReason ?? blockedReason(useUpdateMasterVersion);
  const readOnly = readOnlyReason !== null;
  const optionsReason = readOnly
    ? null
    : blockedReason(
        useReplaceVersionPricingRules,
        useBulkUpsertVariantMatching
      );
  const tableReason = isReady() ? viewOnlyReason : readOnlyReason;
  const canPrice =
    rules !== null && blockedReason(useReplaceVersionPricingRules) === null;
  const canLink =
    loaded.matchings !== null &&
    blockedReason(useBulkUpsertVariantMatching) === null;
  const priceAccess = readPriceAccess(rules, tableReason !== null || !canPrice);
  const stockAccess = readStockAccess(
    loaded.matchings,
    tableReason !== null || !canLink
  );
  const partsNote =
    readOnly && block === null
      ? explainParts({ canPrice, canLink }, tableReason === null, Boolean(live))
      : null;
  const categoryNames = useMemo(
    () => new Map(version.categories.map(({ id, name }) => [id, name])),
    [version.categories]
  );

  const onSale = getLive();
  const before = useMemo(
    () => (onSale ? toEditorDraft(onSale) : null),
    [onSale]
  );
  const liveRows = useMemo(
    () =>
      before
        ? findOldRows(before, { rows: draft.rows, groups: draft.groups })
        : undefined,
    [before, draft.rows, draft.groups]
  );
  const isByRules = priceAccess === 'rules' || priceAccess === 'rulesRead';
  const pricedRows = useMemo(
    () =>
      isByRules
        ? withRulePrices({ rows: draft.rows, groups: draft.groups }, rules).rows
        : draft.rows,
    [isByRules, draft.rows, draft.groups, rules]
  );
  const unsavedPrices = useMemo(
    () =>
      isByRules
        ? new Map(
            draft.rows.filter(hasUnsavedPrice).map((row) => [row.key, row])
          )
        : undefined,
    [isByRules, draft.rows]
  );
  const hasLivePrices = [live?.rules, rules].every(
    (rules) => rules && hasTablePrices(rules)
  );

  const edit = useCallback(
    (change: (draft: EditorDraft) => EditorDraft) => {
      if (!isMounted.current) {
        return;
      }

      const blocked = getBlock();

      if (blocked) {
        toast.error(BLOCK_REASONS[blocked], { id: blocked });

        return;
      }

      update(change);
      schedule();
    },
    [getBlock, update, schedule]
  );

  useLayoutEffect(() => {
    isMounted.current = true;

    return () => {
      isMounted.current = false;
    };
  }, []);

  const isDigitalSaved =
    info.fulfillmentKind === 'digital' &&
    state === 'saved' &&
    unsettled.length === 0 &&
    held.length === 0 &&
    !isStockHeld;
  const isAsking = startOpen || starting || apply.open || deleteOpen;
  const latestReopen = useRef(reopenDraft);

  useLayoutEffect(() => {
    latestReopen.current = reopenDraft;
  });

  const contentChange = getContentChange();
  const reopenHolds = useReopenHolds();
  const isWriting =
    reopenHolds.isHeld ||
    unsettled.some(({ key }) => ['description', 'optionPhotos'].includes(key));

  const reopenCause =
    contentChange ??
    (isDigitalSaved && !isAsking && !isApplying ? 'digital' : null);

  useEffect(() => {
    if (!reopenCause || isWriting) {
      return;
    }

    if (reopenCause === 'digital') {
      toast('디지털 상품은 이 화면에서 이어서 써 주세요.');
      latestReopen.current();

      return;
    }

    const { description, info } = getDraft();
    const typed = [
      toTypedInfoText(
        toProductInfoDraft(version.brand, version.productInfo),
        info
      ),
      description === version.description ? null : description,
    ]
      .filter(Boolean)
      .join('\n\n');

    toast.error('그 사이 다른 곳에서 이 상품을 바꿨어요.', {
      description: [
        '바뀐 내용으로 다시 열어요. 방금 고친 내용은 저장하지 않았으니 다시 넣어 주세요.',
        ...(isDraftLeft() ? [DRAFT_LEFT] : []),
      ].join(' '),
      duration: Infinity,
      closeButton: true,
      action: typed
        ? {
            label: '쓴 내용 복사',
            onClick: (event) => {
              event.preventDefault();
              void copyText(typed);
            },
          }
        : undefined,
    });

    latestReopen.current();
  }, [reopenCause, isWriting, isDraftLeft, getDraft, version]);

  const claimingReporters = useMemo(() => {
    const claimFirst =
      (report: ReportWork): ReportWork =>
      (work) => {
        report(work);

        if (work !== 'settled') {
          void prepare().catch(() => undefined);
        }
      };

    return {
      discount: claimFirst(reporters.discount),
      addons: claimFirst(reporters.addons),
    };
  }, [reporters, prepare]);

  const saveWith: SaveWith = (save) =>
    sendWrite(async () => {
      await prepare();

      return sendWrite(save);
    });
  const uploadGate = useMemo(
    () => ({ prepare, send: sendWrite }),
    [prepare, sendWrite]
  );

  function explainUnsaved(): string[] {
    const blocked = getBlock();

    if (blocked) {
      return [BLOCK_REASONS[blocked]];
    }

    return getHeld()
      .slice(0, 1)
      .map((reason) => HELD_REASONS[reason]);
  }

  function reopen(nextId: string | null) {
    if (isMounted.current) {
      onReopen(nextId);
    }
  }

  function reopenDraft() {
    const change = getContentChange();
    const isLatest =
      latestId.current === live?.version.id ||
      change === 'replaced' ||
      (change !== null && version.id === live?.version.id);

    reopen(isLatest ? null : latestId.current);
  }

  function goToPath(path: string) {
    if (isMounted.current) {
      navigateTo(router, path);
      router.refresh();
    }
  }

  const nameRef = useEditorSeed(
    version.id,
    block !== null,
    state,
    getRules,
    arePicksLinked,
    edit
  );

  const editInfo = useCallback(
    (change: Partial<BasicInformationFormValues>) =>
      edit((current) => ({ ...current, info: { ...current.info, ...change } })),
    [edit]
  );

  const editUnlocked = useCallback(
    (change: (draft: EditorDraft) => EditorDraft) => {
      if (isChoosing.current) {
        toast.error(OPTIONS_LOCKED, { id: OPTIONS_LOCKED });

        return;
      }

      edit(change);
    },
    [edit]
  );

  const editOptions = useCallback(
    (change: (options: Options) => Options) =>
      editUnlocked((current) => {
        const { groups, rows, gone } = change(current);

        return { ...current, groups, rows, gone };
      }),
    [editUnlocked]
  );

  const editRows = useCallback(
    (change: (rows: EditorRow[]) => EditorRow[]) =>
      editUnlocked((current) => ({ ...current, rows: change(current.rows) })),
    [editUnlocked]
  );

  async function chooseOption(variantId: string, choice: HeldChoice) {
    if (isChoosing.current) {
      return;
    }

    isChoosing.current = true;
    setWaitingId(variantId);

    try {
      await chooseLinks(variantId, choice);
    } finally {
      isChoosing.current = false;
      setWaitingId(null);
    }
  }

  function goTo(key: RemainingKey | WorkKey) {
    const isCell = key === 'price' || key === 'stock';

    if (!isCell || !tableRef.current?.focusEmpty(key)) {
      goToField(key);
    }
  }

  async function openPricing() {
    await prepare().catch(() => undefined);

    if (latestId.current === live?.version.id || getContentChange()) {
      return;
    }

    await goWhenSaved(() =>
      navigateTo(
        router,
        `/mall/pricing/${masterId}?versionId=${latestId.current}`
      )
    );
  }

  function readDraftError() {
    const error = getDraftError();

    if (!error) {
      return null;
    }

    return readRefusal(error) ? 'refused' : 'unknown';
  }

  function readProblem() {
    return apply.ended ?? (apply.isInDoubt ? 'doubt' : null);
  }

  async function goWhenSaved(go: () => void) {
    if (isViewOnly) {
      go();

      return;
    }

    const saved = await flush().then(
      () => true,
      () => false
    );

    if (saved && getUnsettled().length === 0 && !hasHeldStock()) {
      go();
    } else {
      guard.ask(go);
    }
  }

  function readLeaveCopy() {
    if (starting) {
      return {
        title: '판매를 시작하고 있어요',
        description: '끝나기 전에 나가면 시작됐는지 알 수 없어요.',
      };
    }

    if (apply.isPublishing) {
      return {
        title: '쇼핑몰에 반영하고 있어요',
        description:
          '끝나기 전에 나가면 반영됐는지 알 수 없어요. 바꾼 재고 연결과 판매 방식은 사라질 수 있어요.',
      };
    }

    const isRestSaved =
      unsettled.length === 0 &&
      !['error', 'saving'].includes(state) &&
      held.length === 0;

    if (!isStockHeld) {
      return {};
    }

    return {
      description: isRestSaved
        ? '지금 나가면 바꾼 재고 연결과 판매 방식이 사라져요. 나머지는 드래프트에 남아요.'
        : '지금 나가면 바꾼 재고 연결과 판매 방식, 아직 저장하지 못한 내용이 사라져요.',
    };
  }

  async function start() {
    setStarting(true);
    setStartError(null);

    try {
      await flush();
    } catch {
      setStartError({
        title: '저장하지 못해서 판매를 시작하지 않았어요.',
        details: explainUnsaved(),
      });
      setStarting(false);

      return;
    }

    if (getUnsettled().length > 0) {
      setStarting(false);

      return;
    }

    try {
      await sendWrite(() =>
        publish.mutateAsync({
          masterId,
          versionId,
          expectedActiveVersionId: null,
          expectedOwnerId: getOwnerId(),
        })
      );
      toast.success('판매를 시작했어요.');
      goToPath(`${PRODUCT_LIST}/${masterId}`);
    } catch (error) {
      if (isTakenOverError(error)) {
        reportRefusal(error);
        setStartOpen(false);
        setStarting(false);

        return;
      }

      setStartError(
        (await readStartConflict(masterId, error)) ??
          formatVersionLifecycleError(error)
      );
      setStarting(false);
    }
  }

  async function prepareRemoval(): Promise<boolean> {
    const isPrepared = await prepare().then(
      () => true,
      () => false
    );
    await flush().catch(() => undefined);
    const blocked = getBlock();

    if (isPrepared && !blocked) {
      return true;
    }

    if (!getContentChange()) {
      toast.error(blocked ? BLOCK_REASONS[blocked] : NOT_REMOVED);
    }

    return false;
  }

  function explainRemoval() {
    if (isCanceling) {
      return '쇼핑몰에 보이는 내용으로 돌아가요. 되돌릴 수 없어요.';
    }

    if (!isOthers) {
      return '지금까지 쓴 내용이 모두 사라져요. 되돌릴 수 없어요.';
    }

    if (hasNameFailed) {
      return '누가 쓴 드래프트인지 확인하지 못했어요. 확인한 뒤에 지울 수 있어요.';
    }

    if (isOwnerUnknown) {
      return '누가 쓴 드래프트인지 찾고 있어요.';
    }

    return staffName
      ? `${staffName} 님이 쓴 내용이 모두 사라져요. 되돌릴 수 없어요.`
      : '쓰던 직원을 더는 찾을 수 없어요. 쓴 내용이 모두 사라져요. 되돌릴 수 없어요.';
  }

  async function removeOpened() {
    if (!isOthers && !(await prepareRemoval())) {
      return;
    }

    const sendRemoval = isOthers ? sendOverOwner : sendWrite;

    try {
      await sendRemoval(() =>
        removeDraft(
          {
            masterId,
            versionId,
            ownerId: isOthers ? version.draftOwnerId : getOwnerId(),
          },
          (draft) => sendRemoval(() => deleteDraft.mutateAsync(draft))
        )
      );

      if (live) {
        toast.success(
          isCanceling ? '바꾼 내용을 취소했어요.' : '드래프트를 지웠어요.'
        );
        reopen(null);

        return;
      }

      toast.success('드래프트를 지웠어요.');
      goToPath(PRODUCT_LIST);
    } catch (error) {
      toast.error(formatVersionLifecycleError(error).title);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <EditorHeader
        masterId={masterId}
        versionId={versionId}
        name={info.name}
        state={state}
        held={held}
        locked={Boolean(version.bulkSessionId)}
        uploading={uploading}
        isStopped={isStopped}
        isViewOnly={isViewOnly}
        isOthers={isOthers}
        live={
          live && {
            hasDraft,
            hasHeldStock: isStockHeld,
            draftError: readDraftError(),
            problem: readProblem(),
          }
        }
        onRetry={() => void retry().catch(() => undefined)}
        onLater={() => void goWhenSaved(() => navigateTo(router, PRODUCT_LIST))}
        onDelete={() => setDeleteOpen(true)}
        onStart={() => {
          if (live) {
            apply.show();

            return;
          }

          setStartError(null);
          setStartOpen(true);
        }}
      />

      {block === 'takenOver' && (
        <TakenOverNotice
          masterId={masterId}
          versionId={versionId}
          sendOverOwner={sendOverOwner}
          onTaken={() => reopen(versionId)}
        />
      )}

      {block === 'optionsChanged' && (
        <OptionsChangedNotice onReopen={reopenDraft} />
      )}

      {block === 'appliedElsewhere' && (
        <AppliedElsewhereNotice onOpenLatest={() => reopen(null)} />
      )}

      {block === 'otherTab' && <OpenElsewhereNotice onRetry={reopenDraft} />}

      {version.id === versionId && !isStopped && !isOpenElsewhere && (
        <LiveNotice
          {...loaded}
          sendOverOwner={sendOverOwner}
          onTaken={() => reopen(versionId)}
        />
      )}

      {version.bulkSessionId && (
        <BulkSessionNotice bulkSessionId={version.bulkSessionId} inEditor />
      )}

      <div
        inert={isApplying}
        className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_248px]"
      >
        <PermissionReadOnly run={useUpdateMasterVersion}>
          <EditorScope
            viewOnlyReason={viewOnlyReason}
            uploadGate={uploadGate}
            holdReopen={reopenHolds.hold}
          >
            <div className="flex min-w-0 flex-col gap-3">
              <EditorCard title="상품 정보">
                <ProductPhotos
                  id={FIELD_IDS.photos}
                  photos={draft.photos}
                  readOnly={readOnly}
                  onChange={(change) =>
                    edit((current) => ({
                      ...current,
                      photos: change(current.photos),
                    }))
                  }
                  onWorkChange={reporters.photos}
                />
                <div className="flex flex-col gap-2">
                  <Label htmlFor={FIELD_IDS.name} className="gap-0">
                    상품명
                    <RequiredMark />
                  </Label>
                  <Input
                    ref={nameRef}
                    id={FIELD_IDS.name}
                    value={info.name}
                    onChange={(event) => editInfo({ name: event.target.value })}
                  />
                  {before && before.info.name.trim() !== info.name.trim() && (
                    <OldValue>{before.info.name}</OldValue>
                  )}
                </div>
                <CategoryPicker
                  id={FIELD_IDS.category}
                  value={toCategoryChoice(info)}
                  names={categoryNames}
                  readOnly={readOnly}
                  saveWith={saveWith}
                  onChange={(change) =>
                    edit((current) => {
                      const { ids, primaryId } = change(
                        toCategoryChoice(current.info)
                      );

                      return {
                        ...current,
                        info: {
                          ...current.info,
                          categoryIds: ids,
                          primaryCategoryId: primaryId,
                        },
                      };
                    })
                  }
                />
                <div className="flex max-w-md flex-col gap-2">
                  <Label htmlFor="editor-brand">브랜드</Label>
                  <Input
                    id="editor-brand"
                    value={info.brand}
                    onChange={(event) =>
                      editInfo({ brand: event.target.value })
                    }
                  />
                </div>
              </EditorCard>

              <div
                id={FIELD_IDS.price}
                tabIndex={-1}
                inert={waitingId !== null}
                className="outline-none"
              >
                <EditorCard title="옵션·가격·재고">
                  {optionsReason && (
                    <p role="note" className="text-sm text-gray-600">
                      옵션을 바꾸면 가격과 재고 연결도 바뀌어서 지금은 볼 수만
                      있어요. {optionsReason}
                    </p>
                  )}
                  {partsNote && (
                    <p role="note" className="text-sm text-gray-600">
                      {partsNote}
                    </p>
                  )}
                  <OptionGroups
                    groups={draft.groups}
                    readOnly={readOnly || optionsReason !== null}
                    onChange={editOptions}
                    onWorkChange={reporters.options}
                  />
                  <PermissionReadOnlyContext.Provider value={tableReason}>
                    <OptionTable
                      ref={tableRef}
                      productName={info.name}
                      groups={draft.groups}
                      rows={pricedRows}
                      newSkus={{
                        allowed:
                          blockedReason(
                            useBulkUpsertVariantMatching,
                            useCreateSku
                          ) === null,
                        unknownKeys: getUnknownRows(),
                        create: createSkus,
                        recheck: recheckSkus,
                      }}
                      countHeld={countHeld}
                      linkConflicts={{
                        edits: getLinkConflicts(),
                        waitingId,
                        choose: (variantId, choice) =>
                          void chooseOption(variantId, choice),
                      }}
                      liveRows={liveRows}
                      hasLivePrices={hasLivePrices}
                      bundleHref={
                        live &&
                        `/matching/products?search=${encodeURIComponent(live.version.name)}`
                      }
                      unsavedPrices={unsavedPrices}
                      priceAccess={priceAccess}
                      stockAccess={stockAccess}
                      countsStock={info.fulfillmentKind !== 'digital'}
                      readOnly={readOnly}
                      blockedReasons={{
                        product: readOnlyReason,
                        price:
                          tableReason ??
                          blockedReason(useReplaceVersionPricingRules),
                        stock:
                          tableReason ??
                          blockedReason(useBulkUpsertVariantMatching),
                        newSku:
                          tableReason ??
                          blockedReason(
                            useBulkUpsertVariantMatching,
                            useCreateSku
                          ),
                      }}
                      onChange={editRows}
                      onOptionsChange={editOptions}
                      onPhotoWorkChange={reporters.optionPhotos}
                      onOpenPricing={() => void openPricing()}
                    />
                  </PermissionReadOnlyContext.Provider>
                  <CheckField
                    label="디지털 상품처럼 재고를 세지 않아요"
                    checked={info.fulfillmentKind === 'digital'}
                    blockedReason={
                      isStockHeld && info.fulfillmentKind !== 'digital'
                        ? DIGITAL_BLOCKED
                        : null
                    }
                    onChange={(checked) =>
                      editInfo({
                        fulfillmentKind: checked ? 'digital' : 'physical',
                      })
                    }
                  />
                </EditorCard>
              </div>

              <div
                id={FIELD_IDS.description}
                ref={descriptionRef}
                tabIndex={-1}
                className="outline-none"
              >
                <EditorCard title="상세설명">
                  <ProductDescriptionCard
                    name={info.name}
                    description={draft.description}
                    descriptionHtml={draft.descriptionHtml}
                    layout={draft.descriptionLayout}
                    initialInfo={toProductInfoDraft(
                      info.brand,
                      info.productInfo
                    )}
                    primaryImageFileId={draft.photos[0] ?? null}
                    isDraft
                    blockedReason={readOnlyReason}
                    pending={false}
                    sectionRef={descriptionRef}
                    onSave={(
                      value,
                      { brand, productInfo },
                      descriptionLayout
                    ) => {
                      edit((current) => ({
                        ...current,
                        description: value.trim() ? value : null,
                        descriptionLayout,
                        info: { ...current.info, brand, productInfo },
                      }));
                      toast('쓴 내용을 상품에 넣었어요.');
                    }}
                    onWorkChange={reporters.description}
                    searchKeywords={{
                      text: info.seoKeywordsText,
                      onAdd: (words) =>
                        edit((current) => ({
                          ...current,
                          info: {
                            ...current.info,
                            seoKeywordsText: addSeoKeywords(
                              current.info.seoKeywordsText,
                              words
                            ),
                          },
                        })),
                    }}
                    onClearLegacy={() =>
                      edit((current) => ({ ...current, descriptionHtml: null }))
                    }
                  />
                </EditorCard>
              </div>

              <EditorCard title="배송">
                <ShippingSection
                  info={info}
                  blockedReason={readOnlyReason}
                  onChange={editInfo}
                />
              </EditorCard>

              <MoreSettings
                masterId={masterId}
                versionId={versionId}
                info={info}
                reporters={claimingReporters}
                live={live?.version}
                isViewOnly={readOnly}
                onPrepare={
                  hasDraft
                    ? undefined
                    : () => void prepare().catch(() => undefined)
                }
                onRefused={reportRefusal}
                sendWrite={sendWrite}
                saveWith={saveWith}
                onChange={editInfo}
              />
            </div>
          </EditorScope>
        </PermissionReadOnly>

        <RemainingList
          items={items}
          onGo={goTo}
          onRecheck={() => void goWhenSaved(reopenDraft)}
        />
      </div>

      <StartDialog
        open={live ? apply.open && apply.step.name === 'blocked' : startOpen}
        isLive={live !== undefined}
        items={items}
        unsettled={unsettled}
        starting={starting || apply.busy}
        error={startError}
        onOpenChange={live ? apply.close : setStartOpen}
        onGo={goTo}
        onStart={() => void start()}
      />
      {live && (
        <ApplyDialog
          apply={apply}
          hasHeldStock={isStockHeld}
          onOpenLatest={() => reopen(null)}
        />
      )}
      <LeaveDialog guard={guard} {...readLeaveCopy()} />
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {isCanceling
                ? '바꾼 내용을 모두 취소할까요?'
                : '드래프트를 지울까요?'}
            </AlertDialogTitle>
            <AlertDialogDescription>{explainRemoval()}</AlertDialogDescription>
          </AlertDialogHeader>
          {hasNameFailed && (
            <Button
              variant="outline"
              className="justify-self-start"
              onClick={() => void staffNames.refetch()}
            >
              다시 시도
            </Button>
          )}
          <AlertDialogFooter>
            <AlertDialogCancel>닫기</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={deleteDraft.isPending || isOwnerUnknown}
              onClick={() => void removeOpened()}
            >
              {isCanceling ? '모두 취소하기' : '지우기'}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
