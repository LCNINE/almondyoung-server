'use client';

import { Suspense, useEffect, useState } from 'react';
import { GripVertical, Plus, Save, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  closestCenter,
  useSensor,
  useSensors,
  type DragEndEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  arrayMove,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Container } from '@/components/admin-ui-experimental/common/container';
import { Header } from '@/components/admin-ui-experimental/common/header';
import { Can } from '@/components/auth/can';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { ProductThumbnailCell } from '@/components/table/table-cells/product-thumbnail-cell';
import { ProductPicker } from '@/features/order/input/add-window/product-picker';
import type { AddItemPick } from '@/features/order/input/add-window/items';
import { useSaveVersionAddons } from '@/lib/services/products/mutations';
import {
  useActiveVersion,
  useAddonRecommendations,
  useVersionAddons,
} from '@/lib/services/products/queries';
import { useProductDetailSuspense } from '@/lib/services/products/use-product-detail';
import type { ProductAddonView } from '@/lib/types/dto/products';
import {
  useReportWork,
  type ReportWork,
  type SaveWith,
} from '../../../use-report-work';
import { canEditProductOptions } from '../options/product-options-model';
import {
  addonEditState,
  ADDON_RECOMMENDATION_HEADING,
  addonKindLabel,
  resolveAddonVersionId,
  toRecommendedPicks,
} from './addons-model';

type Props = { masterId: string; versionId: string | null };

type AddonRow = {
  masterId: string;
  variantId: string;
  label: string;
  productName: string;
  optionText: string;
  price: number | null;
  sellableQuantity: number | null | undefined;
  thumbnail: string | null;
  isAddonOnly: boolean | undefined;
};

const toRow = (addon: ProductAddonView): AddonRow => ({
  masterId: addon.masterId,
  variantId: addon.variantId,
  label: addon.label ?? '',
  productName: addon.productName,
  optionText: addon.optionText,
  price: addon.price,
  sellableQuantity: addon.sellableQuantity,
  thumbnail: addon.thumbnail,
  isAddonOnly: addon.isAddonOnly,
});

const formatPrice = (price: number | null) =>
  price === null ? '가격 없음' : `${price.toLocaleString()}원`;

const formatQuantity = (quantity: number | null | undefined) => {
  if (quantity === undefined) return '저장 후 표시';
  if (quantity === null) return '무제한';

  return quantity.toLocaleString();
};

function AddonRowView({
  row,
  editable,
  sortable,
  busy,
  onLabelChange,
  onRemove,
}: {
  row: AddonRow;
  editable: boolean;
  sortable: boolean;
  busy: boolean;
  onLabelChange: (label: string) => void;
  onRemove: () => void;
}) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } =
    useSortable({ id: row.variantId, disabled: !sortable });
  const kind = addonKindLabel(row.isAddonOnly);

  return (
    <div
      ref={setNodeRef}
      style={{ transform: CSS.Transform.toString(transform), transition }}
      className={`grid grid-cols-[24px_56px_minmax(0,1.4fr)_minmax(0,1.2fr)_90px_90px_32px] items-center gap-3 bg-white p-3 text-sm ${
        isDragging ? 'shadow-sm opacity-80' : ''
      }`}
    >
      {sortable ? (
        <button
          type="button"
          className="cursor-grab touch-none text-gray-300 hover:text-gray-500"
          aria-label="순서 변경"
          {...attributes}
          {...listeners}
        >
          <GripVertical className="size-4" />
        </button>
      ) : (
        <span />
      )}
      <ProductThumbnailCell thumbnail={row.thumbnail} />
      <div className="min-w-0">
        <div className="truncate font-medium text-gray-900">
          {row.productName}
        </div>
        <div className="truncate text-xs text-gray-500">
          {row.optionText || '단일상품'}
          {kind && <span className="text-gray-400"> · {kind}</span>}
        </div>
      </div>
      {editable ? (
        <Input
          aria-label={`${row.productName} 표시명`}
          placeholder={row.productName}
          value={row.label}
          disabled={busy}
          onChange={(e) => onLabelChange(e.target.value)}
        />
      ) : (
        <span className="truncate text-gray-700">
          {row.label || row.productName}
        </span>
      )}
      <span className="text-right text-gray-700">{formatPrice(row.price)}</span>
      <span className="text-right text-gray-700">
        {formatQuantity(row.sellableQuantity)}
      </span>
      {editable ? (
        <button
          type="button"
          className="text-gray-400 hover:text-gray-700"
          aria-label={`${row.productName} 삭제`}
          disabled={busy}
          onClick={onRemove}
        >
          <Trash2 className="size-4" />
        </button>
      ) : (
        <span />
      )}
    </div>
  );
}

function ProductDetailAddonsContent({
  masterId,
  versionId,
  onWorkChange,
  onRefused,
  saveWith,
}: {
  masterId: string;
  versionId: string;
  onWorkChange?: ReportWork;
  onRefused?: (error: unknown) => void;
  saveWith?: SaveWith;
}) {
  const { data: detail } = useProductDetailSuspense(masterId, versionId);
  const addons = useVersionAddons(masterId, versionId);
  const save = useSaveVersionAddons();
  const canEdit = canEditProductOptions(detail);
  const [rows, setRows] = useState<AddonRow[]>([]);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [initialized, setInitialized] = useState(false);
  const [picking, setPicking] = useState(false);
  const recommendations = useAddonRecommendations(masterId, picking);
  const sensors = useSensors(
    useSensor(PointerSensor, { activationConstraint: { distance: 5 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
    })
  );
  const { canAdd, canSave, canReorder } = addonEditState({
    canEdit,
    initialized,
    loadFailed: addons.isError,
    pending: addons.isPending,
    saving,
    dirty,
  });

  const unsavedWork = failed ? 'failed' : 'unsaved';
  const settledWork = dirty ? unsavedWork : 'settled';

  useReportWork(onWorkChange, saving ? 'saving' : settledWork);

  useEffect(() => {
    if (addons.data && !dirty) {
      setRows(addons.data.map(toRow));
      setInitialized(true);
    }
  }, [addons.data, dirty]);

  const change = (next: AddonRow[]) => {
    setRows(next);
    setDirty(true);
  };

  const handleDragEnd = (event: DragEndEvent) => {
    if (!canReorder) return;

    const { active, over } = event;
    if (!over || active.id === over.id) return;

    const from = rows.findIndex((r) => r.variantId === active.id);
    const to = rows.findIndex((r) => r.variantId === over.id);
    if (from === -1 || to === -1) return;

    change(arrayMove(rows, from, to));
  };

  const handlePick = (picks: AddItemPick[]) => {
    if (!canAdd) {
      setPicking(false);

      return;
    }

    const added = picks
      .filter(
        (pick) =>
          pick.masterId && !rows.some((r) => r.variantId === pick.variantId)
      )
      .map((pick): AddonRow => {
        const recommended = recommendations.data?.find(
          (r) => r.variantId === pick.variantId
        );

        return {
          masterId: pick.masterId ?? '',
          variantId: pick.variantId,
          label: '',
          productName: pick.name,
          optionText: pick.optionText,
          price: pick.price,
          sellableQuantity: undefined,
          thumbnail: recommended?.thumbnail ?? null,
          isAddonOnly: recommended?.isAddonOnly,
        };
      });

    setPicking(false);
    if (added.length > 0) change([...rows, ...added]);
  };

  const handleSave = async () => {
    if (!canSave) return;

    const send = () =>
      save.mutateAsync({
        masterId,
        versionId,
        dto: {
          addons: rows.map((r) => ({
            masterId: r.masterId,
            variantId: r.variantId,
            label: r.label.trim() || null,
          })),
        },
      });

    setSaving(true);
    setFailed(false);

    try {
      await (saveWith ? saveWith(send) : send());
      setDirty(false);
      toast.success('선택 옵션을 저장했습니다.');
    } catch (error) {
      setFailed(true);
      onRefused?.(error);
      toast.error(
        error instanceof Error
          ? error.message
          : '선택 옵션 저장에 실패했습니다.'
      );
    } finally {
      setSaving(false);
    }
  };

  return (
    <>
      <Header
        title="선택 옵션 (추가 상품)"
        subtitle={
          canEdit
            ? undefined
            : '선택 옵션은 draft version에서만 수정할 수 있습니다.'
        }
        right={
          canEdit ? (
            <Can run={useSaveVersionAddons}>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="outline"
                  disabled={!canAdd}
                  onClick={() => setPicking(true)}
                >
                  <Plus data-icon="inline-start" />
                  추가 상품 연결
                </Button>
                <Button
                  size="sm"
                  disabled={!canSave}
                  onClick={() => void handleSave()}
                >
                  {saving ? (
                    <Spinner size="sm" />
                  ) : (
                    <Save data-icon="inline-start" />
                  )}
                  {saving ? '저장 중...' : '저장'}
                </Button>
              </div>
            </Can>
          ) : null
        }
      />
      {addons.isPending ? (
        <div className="flex justify-center p-4">
          <Spinner />
        </div>
      ) : addons.isError ? (
        <div role="alert" className="p-3 text-sm text-gray-700">
          선택 옵션을 불러오지 못했습니다.{' '}
          <button
            type="button"
            className="underline"
            onClick={() => void addons.refetch()}
          >
            다시 시도
          </button>
        </div>
      ) : rows.length === 0 ? (
        <div className="p-3 text-sm text-gray-500">연결된 추가 상품 없음</div>
      ) : (
        <DndContext
          sensors={sensors}
          collisionDetection={closestCenter}
          onDragEnd={handleDragEnd}
        >
          <SortableContext
            items={rows.map((r) => r.variantId)}
            strategy={verticalListSortingStrategy}
          >
            <div className="divide-y">
              {rows.map((row) => (
                <AddonRowView
                  key={row.variantId}
                  row={row}
                  editable={canEdit}
                  sortable={canReorder}
                  busy={saving}
                  onLabelChange={(label) =>
                    change(
                      rows.map((r) =>
                        r.variantId === row.variantId ? { ...r, label } : r
                      )
                    )
                  }
                  onRemove={() =>
                    change(rows.filter((r) => r.variantId !== row.variantId))
                  }
                />
              ))}
            </div>
          </SortableContext>
        </DndContext>
      )}
      {picking && canAdd && (
        <ProductPicker
          multi
          initialKeyword=""
          recommended={{
            heading: ADDON_RECOMMENDATION_HEADING,
            items: toRecommendedPicks(recommendations.data ?? []),
          }}
          linkedVariantIds={rows.map((r) => r.variantId)}
          onPick={handlePick}
          onClose={() => setPicking(false)}
        />
      )}
    </>
  );
}

export function ProductDetailAddons({
  masterId,
  versionId,
  onWorkChange,
  onRefused,
  saveWith,
}: Props & {
  onWorkChange?: ReportWork;
  onRefused?: (error: unknown) => void;
  saveWith?: SaveWith;
}) {
  const active = useActiveVersion(masterId, !versionId);
  const resolvedVersionId = resolveAddonVersionId(versionId, active.data?.id);

  if (!resolvedVersionId) return null;

  return (
    <Container>
      <CardErrorBoundary>
        <Suspense
          fallback={
            <>
              <Header title="선택 옵션 (추가 상품)" />
              <div className="flex justify-center p-4">
                <Spinner />
              </div>
            </>
          }
        >
          <ProductDetailAddonsContent
            key={`${masterId}:${resolvedVersionId}`}
            masterId={masterId}
            versionId={resolvedVersionId}
            onWorkChange={onWorkChange}
            onRefused={onRefused}
            saveWith={saveWith}
          />
        </Suspense>
      </CardErrorBoundary>
    </Container>
  );
}
