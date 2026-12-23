'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { PermissionReadOnly } from '@/components/auth/permission-read-only';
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
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePermissionCheck } from '@/hooks/use-permission';
import { navigateTo } from '@/lib/navigation-guard';
import { useCreateSku } from '@/lib/services/inventory/mutations';
import { useBulkUpsertVariantMatching } from '@/lib/services/matching/mutations';
import {
  useDeleteDraftProductVersion,
  usePublishProductVersion,
  useReplaceVersionPricingRules,
  useUpdateMasterVersion,
} from '@/lib/services/products/mutations';
import { ProductDescriptionCard } from '../../products-detail/components/description';
import { toProductInfoDraft } from '../../products-detail/components/description/product-info-fill';
import type { BasicInformationFormValues } from '../../products-detail/components/general/basic-information-model';
import { BulkSessionNotice } from '../../products-detail/components/version-lifecycle-actions/bulk-session-notice';
import {
  formatVersionLifecycleError,
  type VersionLifecycleError,
} from '../../products-detail/components/version-lifecycle-actions/version-lifecycle-actions-model';
import {
  CategoryPicker,
  type CategoryChoice,
} from '../components/category-picker';
import { CheckField } from '../components/check-field';
import { EditorCard, RequiredMark } from '../components/editor-card';
import { EditorHeader } from '../components/editor-header';
import { LeaveDialog } from '../components/leave-dialog';
import {
  ADDONS_ID,
  DISCOUNT_ID,
  MoreSettings,
} from '../components/more-settings';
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
import type { LoadedEditor } from '../lib/save-plan';
import { useEditorDraft } from '../lib/use-editor-draft';
import { useEditorSeed } from '../lib/use-editor-seed';
import { useEditorSave } from '../lib/use-editor-save';
import { useLeaveGuard } from '../lib/use-leave-guard';
import { useUnsavedWork, type WorkKey } from '../lib/use-unsaved-work';
import type { EditorDraft } from '../model/editor-draft';
import type { EditorRow } from '../model/editor-row';
import type { Options } from '../model/option-edits';
import { getRemaining, type RemainingKey } from '../model/remaining';
import { readPolicies } from '../model/row-edits';
import { readPriceAccess, readStockAccess } from '../model/table-access';

const PRODUCT_LIST = '/mall/products-list';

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
  onReload,
}: {
  loaded: LoadedEditor;
  onReload: () => void;
}) {
  const { version } = loaded;
  const { masterId, id: versionId } = version;
  const router = useRouter();
  const { canRun, blockedReason } = usePermissionCheck();
  const publish = usePublishProductVersion();
  const deleteDraft = useDeleteDraftProductVersion();
  const { draft, update, getForm, updateForm, markGone, recover } =
    useEditorDraft(loaded);
  const { unsettled, getUnsettled, reporters } = useUnsavedWork();
  const { state, schedule, flush, getHeld, createSkus, recheckSkus } =
    useEditorSave({
      masterId,
      versionId,
      loaded,
      getForm,
      updateForm,
      markGone,
      recover,
      reportNewSkus: reporters.stock,
    });
  const descriptionRef = useRef<HTMLDivElement>(null);
  const tableRef = useRef<OptionTableHandle>(null);
  const [policies] = useState(() => readPolicies(draft.rows, loaded.matchings));
  const uploading = unsettled.some(({ key }) => key === 'photos');
  const [startOpen, setStartOpen] = useState(false);
  const [starting, setStarting] = useState(false);
  const [startError, setStartError] = useState<VersionLifecycleError | null>(
    null
  );
  const [deleteOpen, setDeleteOpen] = useState(false);
  const held = getHeld();
  const guard = useLeaveGuard(
    unsettled.length > 0 ||
      state === 'saving' ||
      state === 'error' ||
      held.length > 0,
    PRODUCT_LIST
  );
  const { info } = draft;
  const items = getRemaining(draft, loaded);
  const readOnlyReason = blockedReason(useUpdateMasterVersion);
  const readOnly = readOnlyReason !== null;
  const priceAccess = readPriceAccess(
    loaded.rules,
    readOnly || blockedReason(useReplaceVersionPricingRules) !== null
  );
  const stockAccess = readStockAccess(
    loaded.matchings,
    readOnly || blockedReason(useBulkUpsertVariantMatching) !== null
  );
  const categoryNames = useMemo(
    () => new Map(version.categories.map(({ id, name }) => [id, name])),
    [version.categories]
  );

  const edit = useCallback(
    (change: (draft: EditorDraft) => EditorDraft) => {
      update(change);
      schedule();
    },
    [update, schedule]
  );

  const nameRef = useEditorSeed(versionId, edit);

  const editInfo = useCallback(
    (change: Partial<BasicInformationFormValues>) =>
      edit((current) => ({ ...current, info: { ...current.info, ...change } })),
    [edit]
  );

  const editOptions = useCallback(
    (change: (options: Options) => Options) =>
      edit((current) => {
        const { groups, rows, gone } = change(current);

        return { ...current, groups, rows, gone };
      }),
    [edit]
  );

  const editRows = useCallback(
    (change: (rows: EditorRow[]) => EditorRow[]) =>
      edit((current) => ({ ...current, rows: change(current.rows) })),
    [edit]
  );

  function goTo(key: RemainingKey | WorkKey) {
    const isCell = key === 'price' || key === 'stock';

    if (!isCell || !tableRef.current?.focusEmpty(key)) {
      goToField(key);
    }
  }

  async function retry() {
    await flush().catch(() => undefined);
  }

  async function goWhenSaved(go: () => void) {
    const saved = await flush().then(
      () => true,
      () => false
    );

    if (saved && getUnsettled().length === 0) {
      go();
    } else {
      guard.ask(go);
    }
  }

  async function start() {
    setStarting(true);
    setStartError(null);

    try {
      await flush();
    } catch {
      setStartError({
        title: '저장하지 못해서 판매를 시작하지 않았어요.',
        details: [],
      });
      setStarting(false);

      return;
    }

    if (getUnsettled().length > 0) {
      setStarting(false);

      return;
    }

    try {
      await publish.mutateAsync({ masterId, versionId });
      toast.success('판매를 시작했어요.');
      navigateTo(router, `${PRODUCT_LIST}/${masterId}`);
      router.refresh();
    } catch (error) {
      setStartError(formatVersionLifecycleError(error));
      setStarting(false);
    }
  }

  async function removeDraft() {
    await flush().catch(() => undefined);

    try {
      await deleteDraft.mutateAsync({ masterId, versionId });
      toast.success('드래프트를 지웠어요.');
      navigateTo(router, PRODUCT_LIST);
      router.refresh();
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
        onRetry={() => void retry()}
        onLater={() => void goWhenSaved(() => navigateTo(router, PRODUCT_LIST))}
        onDelete={() => setDeleteOpen(true)}
        onStart={() => {
          setStartError(null);
          setStartOpen(true);
        }}
      />

      {version.bulkSessionId && (
        <BulkSessionNotice bulkSessionId={version.bulkSessionId} inEditor />
      )}

      <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_248px]">
        <PermissionReadOnly run={useUpdateMasterVersion}>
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
              </div>
              <CategoryPicker
                id={FIELD_IDS.category}
                value={toCategoryChoice(info)}
                names={categoryNames}
                readOnly={readOnly}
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
                  onChange={(event) => editInfo({ brand: event.target.value })}
                />
              </div>
            </EditorCard>

            <div id={FIELD_IDS.price} tabIndex={-1} className="outline-none">
              <EditorCard title="옵션·가격·재고">
                <OptionGroups
                  groups={draft.groups}
                  readOnly={readOnly}
                  onChange={editOptions}
                  onWorkChange={reporters.options}
                />
                <OptionTable
                  ref={tableRef}
                  productName={info.name}
                  groups={draft.groups}
                  rows={draft.rows}
                  newSkus={{
                    allowed:
                      blockedReason(
                        useBulkUpsertVariantMatching,
                        useCreateSku
                      ) === null,
                    unread: unsettled.some(
                      ({ key, work }) => key === 'stock' && work === 'failed'
                    ),
                    create: createSkus,
                    recheck: recheckSkus,
                  }}
                  policies={policies}
                  priceAccess={priceAccess}
                  stockAccess={stockAccess}
                  countsStock={info.fulfillmentKind !== 'digital'}
                  readOnly={readOnly}
                  onChange={editRows}
                  onOptionsChange={editOptions}
                  onPhotoWorkChange={reporters.optionPhotos}
                  onOpenPricing={() =>
                    void goWhenSaved(() =>
                      navigateTo(
                        router,
                        `/mall/pricing/${masterId}?versionId=${versionId}`
                      )
                    )
                  }
                />
                <CheckField
                  label="디지털 상품처럼 재고를 세지 않아요"
                  checked={info.fulfillmentKind === 'digital'}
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
                  initialInfo={toProductInfoDraft(info.brand, info.productInfo)}
                  isDraft
                  canWrite={canRun(useUpdateMasterVersion)}
                  pending={false}
                  sectionRef={descriptionRef}
                  onSave={(value, { brand, productInfo }) => {
                    edit((current) => ({
                      ...current,
                      description: value.trim() ? value : null,
                      info: { ...current.info, brand, productInfo },
                    }));
                    toast('쓴 내용을 상품에 넣었어요.');
                  }}
                  onWorkChange={reporters.description}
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
              reporters={reporters}
              onChange={editInfo}
            />
          </div>
        </PermissionReadOnly>

        <RemainingList
          items={items}
          onGo={goTo}
          onRecheck={() => void goWhenSaved(onReload)}
        />
      </div>

      <StartDialog
        open={startOpen}
        items={items}
        unsettled={unsettled}
        starting={starting}
        error={startError}
        onOpenChange={setStartOpen}
        onGo={goTo}
        onStart={() => void start()}
      />
      <LeaveDialog guard={guard} />
      <AlertDialog open={deleteOpen} onOpenChange={setDeleteOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>드래프트를 지울까요?</AlertDialogTitle>
            <AlertDialogDescription>
              지금까지 쓴 내용이 모두 사라져요. 되돌릴 수 없어요.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>닫기</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-white hover:bg-destructive/90"
              disabled={deleteDraft.isPending}
              onClick={() => void removeDraft()}
            >
              지우기
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
