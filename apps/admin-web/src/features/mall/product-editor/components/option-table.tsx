'use client';

import {
  Fragment,
  useEffect,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Ref,
} from 'react';
import { toast } from 'sonner';
import { PermissionReadOnlyContext } from '@/components/auth/permission-read-only-context';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils/ui';
import type { ProductOptionGroupFormRow } from '../../products-detail/components/options/product-options-model';
import { scrollBehavior } from '../lib/drag-motion';
import type { NewSkuResult } from '../lib/editor-saver';
import type { CreateSkusResult } from '../lib/use-editor-save';
import {
  HELD_LIMIT,
  HELD_LIMIT_REASON,
  type HeldChoice,
  type NewSkuRequest,
  type OptionConflict,
} from '../lib/save-plan';
import type { ReportWork } from '../../use-report-work';
import type { ChangeOptions } from '../lib/use-photo-batch';
import { listOptions } from '../model/editor-diff';
import type { EditorRow } from '../model/editor-row';
import type { NamedSku, RowScope } from '../model/match-sku';
import {
  readPastedPrices,
  type PriceChange,
  type PriceField,
} from '../model/money';
import {
  fillRows,
  linkSkus,
  pastePrices,
  revertRows,
  type FillValues,
} from '../model/row-edits';
import {
  countFilters,
  findHiddenKeys,
  isPriceEmpty,
  isStockEmpty,
  type RowFilter,
} from '../model/row-filter';
import { listPhotoGroups, readRowPhotos } from '../model/option-photos';
import { changeSaleMode } from '../model/sale-mode';
import { isUnlinked, withSku } from '../model/stock-links';
import type { PriceAccess, StockAccess } from '../model/table-access';
import { BulkFillBar } from './bulk-fill-bar';
import { cellId } from './cell-id';
import { RequiredMark } from './editor-card';
import { LinkConflict } from './link-conflict';
import { LinkSkusDialog } from './link-skus-dialog';
import { NewSkuDialog, explainResult } from './new-sku-dialog';
import { OptionPhotos, type OptionPhotosHandle } from './option-photos';
import { COLUMN_COUNT, OptionRow, type RowActions } from './option-row';

const FILTER_ABOVE = 10;

const FILTER_LABELS: Record<RowFilter, string> = {
  all: '전체',
  price: '판매가 없음',
  stock: '재고 연결 안 됨',
  photo: '사진 없음',
};

const NOTHING: ReadonlySet<string> = new Set();

const LOCKED_PRICES: Partial<Record<PriceAccess, PriceAccess>> = {
  edit: 'read',
  rules: 'rulesRead',
};

function describeSkipped(count: number): string {
  return `저장을 기다리는 옵션 ${count}개는 바꾸지 않았어요.`;
}

type EmptyField = 'price' | 'stock';

export type OptionTableHandle = {
  focusEmpty: (field: EmptyField) => boolean;
};

export type NewSkus = {
  allowed: boolean;
  unknownKeys: ReadonlySet<string>;
  create: (requests: NewSkuRequest[]) => Promise<CreateSkusResult>;
  recheck: () => Promise<NewSkuResult | null>;
};

export type LinkConflicts = {
  edits: OptionConflict[];
  choose: (variantId: string, choice: HeldChoice) => Promise<void>;
};

type StockDialog = { scope: RowScope } & (
  | { kind: 'link' }
  | { kind: 'create'; rowKey: string | null }
);

type Props = {
  ref?: Ref<OptionTableHandle>;
  productName: string;
  groups: ProductOptionGroupFormRow[];
  rows: EditorRow[];
  newSkus: NewSkus;
  countHeld?: (rows: EditorRow[]) => number;
  linkConflicts?: LinkConflicts;
  liveRows?: ReadonlyMap<string, EditorRow>;
  hasLivePrices?: boolean;
  bundleHref?: string;
  unsavedPrices?: ReadonlyMap<string, EditorRow>;
  priceAccess: PriceAccess;
  stockAccess: StockAccess;
  countsStock: boolean;
  readOnly: boolean;
  onChange: (change: (rows: EditorRow[]) => EditorRow[]) => void;
  onOptionsChange: ChangeOptions;
  onPhotoWorkChange: ReportWork;
  onOpenPricing: () => void;
};

export function OptionTable({
  ref,
  productName,
  groups,
  rows,
  newSkus,
  countHeld = () => 0,
  linkConflicts,
  liveRows,
  hasLivePrices = false,
  bundleHref,
  unsavedPrices,
  priceAccess,
  stockAccess,
  countsStock,
  readOnly,
  onChange,
  onOptionsChange,
  onPhotoWorkChange,
  onOpenPricing,
}: Props) {
  const [query, setQuery] = useState('');
  const [filter, setFilter] = useState<RowFilter>('all');
  const [hiddenKeys, setHiddenKeys] = useState(NOTHING);
  const [selection, setSelection] = useState(NOTHING);
  const [typingKey, setTypingKey] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [focusTarget, setFocusTarget] = useState<{ id: string } | null>(null);
  const [stockDialog, setStockDialog] = useState<StockDialog | null>(null);
  const [rechecking, setRechecking] = useState(false);
  const [choosing, setChoosing] = useState(NOTHING);
  const isSkuUnknown = newSkus.unknownKeys.size > 0;
  const canCreateSku = newSkus.allowed && !isSkuUnknown;
  const photosRef = useRef<OptionPhotosHandle>(null);
  const [photoGroupId, setPhotoGroupId] = useState<string | null>(null);
  const photos = useMemo(
    () => readRowPhotos(rows, groups, photoGroupId),
    [rows, groups, photoGroupId]
  );
  const identity = rows.map((row) => `${row.key}:${row.label}`).join('|');
  const [filteredIdentity, setFilteredIdentity] = useState(identity);
  const canFilter = rows.length > FILTER_ABOVE;
  const conflictByKey = new Map(
    linkConflicts?.edits.map((edit) => [edit.row.key, edit])
  );
  const visible = canFilter
    ? rows.filter((row) => !hiddenKeys.has(row.key))
    : rows;
  const hidden = canFilter ? rows.filter((row) => hiddenKeys.has(row.key)) : [];
  const selected = rows.filter((row) => selection.has(row.key));
  const hiddenCount = selected.filter((row) => !visible.includes(row)).length;
  const isAllSelected =
    visible.length > 0 && visible.every((row) => selection.has(row.key));
  const counts = countFilters(rows, photos);
  const filters: RowFilter[] = [
    'all',
    ...(priceAccess === 'edit' || priceAccess === 'read'
      ? (['price'] as const)
      : []),
    ...(countsStock && stockAccess !== 'unknown' ? (['stock'] as const) : []),
    'photo',
  ];
  const latest = useRef({
    visible,
    photos,
    productName,
    onOpenPricing,
    recheck,
    countHeld,
    choosing,
  });

  useLayoutEffect(() => {
    latest.current = {
      visible,
      photos,
      productName,
      onOpenPricing,
      recheck,
      countHeld,
      choosing,
    };
  });

  useEffect(() => {
    const cell = focusTarget && document.getElementById(focusTarget.id);

    if (cell) {
      cell.scrollIntoView({ behavior: scrollBehavior(), block: 'center' });
      cell.focus({ preventScroll: true });
    }
  }, [focusTarget]);

  function show(nextQuery: string, nextFilter: RowFilter) {
    setQuery(nextQuery);
    setFilter(nextFilter);
    setHiddenKeys(findHiddenKeys(rows, photos, nextQuery, nextFilter));
  }

  if (identity !== filteredIdentity) {
    const hidden = findHiddenKeys(rows, photos, query, filter);
    setFilteredIdentity(identity);
    setHiddenKeys(new Set([...hidden].filter((key) => key !== typingKey)));
  }

  useImperativeHandle(ref, () => ({
    focusEmpty: (field) => {
      const canFocus = field === 'price' ? priceAccess === 'edit' : countsStock;
      const isEmpty = field === 'price' ? isPriceEmpty : isStockEmpty;
      const target = rows.find(isEmpty) ?? rows[0];

      if (!canFocus || !target) {
        return false;
      }

      if (!visible.includes(target)) {
        show('', 'all');
      }

      setFocusTarget({ id: cellId(field, target.key) });

      return true;
    },
  }));

  const { actions, editWithUndo } = useMemo(() => {
    function changeMany(change: (rows: EditorRow[]) => EditorRow[]) {
      const { countHeld, choosing } = latest.current;
      let before: EditorRow[] = [];
      let after: EditorRow[] = [];
      let skipped = 0;
      let isOver = false;

      onChange((current) => {
        const oldByKey = new Map(current.map((row) => [row.key, row]));
        const wanted = change(current);
        const locked = wanted.filter(
          (row) => choosing.has(row.key) && oldByKey.get(row.key) !== row
        );
        const next = wanted.map((row) =>
          locked.includes(row) ? (oldByKey.get(row.key) ?? row) : row
        );
        const count = countHeld(next);

        before = current;
        skipped = locked.length;
        isOver = count > HELD_LIMIT && count > countHeld(current);
        after = isOver ? current : next;

        return after;
      });

      if (isOver) {
        toast.error(HELD_LIMIT_REASON);
      }

      return { before, after, skipped, isOver };
    }

    function editWithUndo(
      describe: (skipped: number) => string,
      change: (rows: EditorRow[]) => EditorRow[]
    ): boolean {
      const { before, after, skipped, isOver } = changeMany(change);

      if (isOver) {
        return false;
      }

      if (skipped > 0 && after.every((row, index) => row === before[index])) {
        toast.error(describeSkipped(skipped));

        return false;
      }

      const message = [
        describe(skipped),
        ...(skipped > 0 ? [describeSkipped(skipped)] : []),
      ].join(' ');

      toast(message, {
        action: {
          label: '되돌리기',
          onClick: () => {
            const undone = changeMany((current) =>
              revertRows(current, before, after)
            );

            if (undone.skipped > 0 && !undone.isOver) {
              toast.error(describeSkipped(undone.skipped));
            }
          },
        },
      });

      return true;
    }

    function editRow(key: string, change: (row: EditorRow) => EditorRow) {
      if (latest.current.choosing.has(key)) {
        toast.error(describeSkipped(1));

        return;
      }

      onChange((current) =>
        current.map((row) => (row.key === key ? change(row) : row))
      );
    }

    function pasteFrom(key: string, field: PriceField, text: string): boolean {
      const pasted = readPastedPrices(text, field);

      if (!pasted.ok) {
        toast.error(pasted.reason);

        return false;
      }

      const shown = latest.current.visible;
      const start = shown.findIndex((row) => row.key === key);
      const targets = shown.slice(start, start + pasted.lines.length);
      const changes = new Map<string, PriceChange>(
        targets.map((row, index) => [row.key, pasted.lines[index]])
      );
      const extra = pasted.lines.length - targets.length;

      editWithUndo(
        (skipped) =>
          `가격 ${targets.length - skipped}줄을 채웠어요.${extra > 0 ? ` 옵션보다 많은 ${extra}줄은 넣지 않았어요.` : ''}`,
        (current) => pastePrices(current, changes)
      );

      return true;
    }

    const actions: RowActions = {
      edit: (key, change) => editRow(key, (row) => ({ ...row, ...change })),
      changeSaleMode: (key, saleMode) =>
        editRow(key, (row) => changeSaleMode(row, saleMode)),
      paste: pasteFrom,
      focusBelow: (key, field) => {
        const shown = latest.current.visible;
        const next = shown[shown.findIndex((row) => row.key === key) + 1];

        if (next) {
          document.getElementById(cellId(field, next.key))?.focus();
        }
      },
      select: (key, isSelected) =>
        setSelection((current) => {
          const next = new Set(current);

          if (isSelected) {
            next.add(key);
          } else {
            next.delete(key);
          }

          return next;
        }),
      toggle: (key) => setOpenKey((current) => (current === key ? null : key)),
      linkSku: (key, sku) =>
        editWithUndo(
          () => (sku ? '재고를 연결했어요.' : '재고 연결을 끊었어요.'),
          (current) =>
            current.map((row) => (row.key === key ? withSku(row, sku) : row))
        ),
      createSku: (rowKey) =>
        setStockDialog({
          kind: 'create',
          rowKey,
          scope: { keys: new Set([rowKey]), text: '이 옵션' },
        }),
      recheckSkus: () => void latest.current.recheck(),
      readProductName: () => latest.current.productName,
      editPhoto: (key) => {
        const photo = latest.current.photos.get(key);

        if (photo) {
          photosRef.current?.edit(photo.valueId);
        }
      },
      removePhoto: (key) => {
        const photo = latest.current.photos.get(key);

        if (photo) {
          photosRef.current?.remove(photo.valueId);
        }
      },
      openPricing: () => latest.current.onOpenPricing(),
    };

    return { actions, editWithUndo };
  }, [onChange]);

  function selectVisible(isSelected: boolean) {
    setSelection((current) => {
      const next = new Set(current);

      for (const { key } of visible) {
        if (isSelected) {
          next.add(key);
        } else {
          next.delete(key);
        }
      }

      return next;
    });
  }

  const targets = selected.length > 0 ? selected : visible;
  const scopeText = `${describeScope()} 옵션 ${targets.length}개`;
  const hiddenText =
    hiddenCount > 0
      ? ` 지금 안 보이는 옵션 ${hiddenCount}개도 들어 있어요.`
      : '';
  const canLinkMany =
    stockAccess === 'edit' &&
    countsStock &&
    targets.some((row) => row.active && isUnlinked(row));

  function describeScope(): string {
    if (selected.length > 0) {
      return '선택한';
    }

    return visible.length < rows.length ? '지금 보이는' : '전체';
  }

  function readScope(): RowScope {
    return { keys: new Set(targets.map((row) => row.key)), text: scopeText };
  }

  function fill(values: FillValues) {
    const keys = new Set(targets.map((row) => row.key));

    const isDone = editWithUndo(
      (skipped) => `옵션 ${keys.size - skipped}개에 넣었어요.`,
      (current) => fillRows(current, keys, values)
    );

    if (isDone) {
      setSelection(NOTHING);
    }
  }

  function linkMany(skus: ReadonlyMap<string, NamedSku>) {
    const isDone = editWithUndo(
      (skipped) => `재고 ${skus.size - skipped}개를 연결했어요.`,
      (current) => linkSkus(current, skus)
    );

    if (!isDone) {
      return;
    }

    if (stockDialog?.kind !== 'create' || !stockDialog.rowKey) {
      setSelection(NOTHING);
    }
  }

  function closeStockDialog() {
    if (stockDialog?.kind === 'create' && stockDialog.rowKey) {
      setFocusTarget({ id: cellId('stock', stockDialog.rowKey) });
    }

    setStockDialog(null);
  }

  async function choose(key: string, variantId: string, choice: HeldChoice) {
    setChoosing((current) => new Set([...current, key]));

    try {
      await linkConflicts?.choose(variantId, choice);
    } finally {
      setChoosing(
        (current) => new Set([...current].filter((item) => item !== key))
      );
    }
  }

  function renderConflict({ key, variantId }: EditorRow) {
    const edit = conflictByKey.get(key);
    const [option] = edit ? listOptions([edit]) : [];

    return (
      option &&
      variantId &&
      linkConflicts && (
        <TableRow className="bg-gray-50 hover:bg-gray-50">
          <TableCell />
          <TableCell
            colSpan={COLUMN_COUNT - 1}
            className="py-3 whitespace-normal"
          >
            <LinkConflict
              option={option}
              waiting={choosing.has(key)}
              onChoose={(choice) => void choose(key, variantId, choice)}
            />
          </TableCell>
        </TableRow>
      )
    );
  }

  async function recheck() {
    if (rechecking) {
      return;
    }

    setRechecking(true);
    const result = await newSkus.recheck();
    setRechecking(false);

    if (!result) {
      return;
    }

    if (result.status === 'unknown') {
      toast.error('아직 확인하지 못했어요. 잠시 뒤 다시 눌러 주세요.');

      return;
    }

    const message = explainResult(result);

    if (result.status === 'created') {
      toast.success(message);
    } else {
      toast.error(message);
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {canFilter && (
        <div className="flex flex-wrap gap-2.5">
          <PermissionReadOnlyContext.Provider value={null}>
            <Input
              value={query}
              placeholder="옵션 이름으로 찾기"
              aria-label="옵션 이름으로 찾기"
              autoComplete="off"
              className="h-10 min-w-0 flex-[1_1_220px]"
              onChange={(event) => show(event.target.value, filter)}
            />
          </PermissionReadOnlyContext.Provider>
          <div className="flex overflow-x-auto rounded-md border">
            {filters.map((key) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                className={cn(
                  'h-[38px] shrink-0 cursor-pointer border-l px-3.5 text-sm first:border-l-0',
                  filter === key
                    ? 'bg-gray-700 font-semibold text-white'
                    : 'bg-white hover:bg-gray-50'
                )}
                onClick={() => show(query, key)}
              >
                {FILTER_LABELS[key]} {counts[key]}
              </button>
            ))}
          </div>
        </div>
      )}

      {!readOnly && (
        <BulkFillBar
          selectedCount={selected.length}
          targetCount={targets.length}
          scopeText={scopeText}
          hiddenText={hiddenText}
          priceAccess={priceAccess}
          stockAccess={stockAccess}
          onFill={fill}
          onClear={() => setSelection(NOTHING)}
          photoAction={
            listPhotoGroups(groups).length > 0 && (
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => photosRef.current?.open()}
              >
                사진 여러 장 올리기
              </Button>
            )
          }
        >
          {canLinkMany && (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() =>
                  setStockDialog({ kind: 'link', scope: readScope() })
                }
              >
                이름이 같은 재고 연결하기
              </Button>
              {canCreateSku && (
                <Button
                  type="button"
                  size="sm"
                  variant="outline"
                  onClick={() =>
                    setStockDialog({
                      kind: 'create',
                      rowKey: null,
                      scope: readScope(),
                    })
                  }
                >
                  없는 재고 만들기
                </Button>
              )}
            </>
          )}
        </BulkFillBar>
      )}

      {!readOnly && (
        <OptionPhotos
          ref={photosRef}
          productName={productName}
          groups={groups}
          chosenGroupId={photoGroupId}
          onChange={onOptionsChange}
          onGroupChosen={setPhotoGroupId}
          onWorkChange={onPhotoWorkChange}
        />
      )}

      {isSkuUnknown && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-md border px-3.5 py-2.5 text-sm"
        >
          <p className="font-semibold">
            새 재고가 만들어졌는지 확인하지 못했어요.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={rechecking}
            onClick={() => void recheck()}
          >
            다시 확인하기
          </Button>
        </div>
      )}

      <div
        className={cn(
          'overflow-x-auto rounded-md border',
          canFilter && 'max-h-[540px] overflow-y-auto'
        )}
        onFocus={({ target }) =>
          setTypingKey(
            target.closest('[data-row]')?.getAttribute('data-row') ?? null
          )
        }
        onBlur={() => setTypingKey(null)}
      >
        <table className="w-full min-w-[830px] text-sm">
          <TableHeader className="sticky top-0 z-10 bg-gray-100">
            <TableRow className="hover:bg-gray-100">
              <TableHead className="w-9">
                <Checkbox
                  aria-label="전체 선택"
                  className="data-[state=checked]:border-[#1c84c6] data-[state=checked]:bg-[#1c84c6]"
                  checked={isAllSelected}
                  onCheckedChange={(next) => selectVisible(next === true)}
                />
              </TableHead>
              <TableHead className="w-[21%]">옵션</TableHead>
              <TableHead className="w-28">
                판매가
                <RequiredMark />
              </TableHead>
              <TableHead className="w-28">멤버십가</TableHead>
              <TableHead>연결된 재고</TableHead>
              <TableHead className="w-[186px]">판매 방식</TableHead>
              <TableHead className="w-20" />
            </TableRow>
          </TableHeader>
          <TableBody>
            {visible.length === 0 && (
              <TableRow>
                <TableCell
                  colSpan={7}
                  className="py-6 text-center text-gray-500"
                >
                  맞는 옵션이 없어요.
                </TableCell>
              </TableRow>
            )}
            {hidden.map((row) => (
              <Fragment key={row.key}>{renderConflict(row)}</Fragment>
            ))}
            {visible.map((row) => {
              const isLocked = choosing.has(row.key);

              return (
                <Fragment key={row.key}>
                  <OptionRow
                    row={row}
                    old={liveRows?.get(row.key)}
                    hasOldPrice={hasLivePrices}
                    bundleHref={bundleHref}
                    photoId={photos.get(row.key)?.photoId ?? null}
                    photoName={photos.get(row.key)?.name ?? null}
                    selected={selection.has(row.key)}
                    open={openKey === row.key}
                    unsaved={unsavedPrices?.get(row.key)}
                    priceAccess={
                      (isLocked && LOCKED_PRICES[priceAccess]) || priceAccess
                    }
                    stockAccess={
                      isLocked && stockAccess === 'edit' ? 'read' : stockAccess
                    }
                    countsStock={countsStock}
                    canCreateSku={canCreateSku}
                    isSkuUnknown={newSkus.unknownKeys.has(row.key)}
                    readOnly={readOnly || isLocked}
                    actions={actions}
                  />
                  {renderConflict(row)}
                </Fragment>
              );
            })}
          </TableBody>
        </table>
      </div>

      {priceAccess === 'edit' && (
        <p className="text-sm text-gray-500">
          Enter를 누르면 아래 칸으로 가요. 엑셀에서 복사한 가격을 붙여넣으면
          아래로 채워져요.
        </p>
      )}

      {stockDialog?.kind === 'link' && (
        <LinkSkusDialog
          scope={stockDialog.scope}
          productName={productName}
          groups={groups}
          rows={rows}
          onLink={linkMany}
          onClose={closeStockDialog}
        />
      )}
      {stockDialog?.kind === 'create' && (
        <NewSkuDialog
          isLive={liveRows !== undefined}
          rowKey={stockDialog.rowKey}
          scope={stockDialog.scope}
          productName={productName}
          groups={groups}
          rows={rows}
          onCreate={newSkus.create}
          onLink={linkMany}
          onClose={closeStockDialog}
        />
      )}
    </div>
  );
}
