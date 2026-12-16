import { useCallback, useEffect, useRef, useState } from 'react';
import { useWarehouse } from '../../app/warehouse-context';
import { useApiClient } from '../../core/data/ApiClientProvider';
import { cn } from '../../core/design/cn';
import { useHumanKeys, useScanner } from '../../core/hardware/scan/useScanner';
import { workSummary } from '../../core/operations/pendingWork';
import { useWorkPermissions } from '../../core/operations/useWorkCapabilities';
import { useWorkAreaBlocked } from '../../core/operations/WorkBoundary';
import { ApiError } from '../../core/data/httpClient';
import { useAdjustStock } from '../../domains/inventory/useAdjustStock';
import { useSkuWarehouseStock } from '../../domains/inventory/useSkuDetail';
import type { LocationContentItem } from '../../domains/movement/types';
import { useLocationContents } from '../../domains/movement/useLocationContents';
import {
  useShowActions,
  useStationActions,
  useStationKeyHints,
  type KeyHint,
} from '../ActionRegistry';
import type { StationAction } from '../actions';
import { useFeedback } from '../feedback/FeedbackProvider';
import { ItemPhoto } from '../outbound/CurrentItem';
import { ScanField } from '../outbound/panels';
import { useToast } from '../ui/Toast';
import { WorkFrame, WorkSentence } from '../ui/WorkFrame';
import { AdjustDialog } from './AdjustDialog';
import { adjustRejection } from './adjustRejection';
import { FIND_ACTIONS } from './findActions';
import { resolveFindCode } from './resolveFindCode';

const KEY_HINTS: readonly KeyHint[] = [{ keys: '↑↓', label: '상품 고르기' }];

interface Shelf {
  id: string;
  code: string;
}

interface Adjusting {
  row: LocationContentItem;
  from: number;
}

interface Picked {
  skuId: string;
  name: string;
  imageFileIds: readonly string[];
}

const pickedOf = (row: LocationContentItem): Picked => ({
  skuId: row.skuId,
  name: row.skuName,
  imageFileIds: row.imageFileIds ?? [],
});

function FindContent() {
  const { warehouseId, isSet } = useWarehouse();
  const api = useApiClient();
  const { signal } = useFeedback();
  const [shelf, setShelf] = useState<Shelf | null>(null);
  const [picked, setPicked] = useState<Picked | null>(null);
  const [meta, setMeta] = useState('찾기');
  const [alert, setAlert] = useState<string | null>(null);
  const [working, setWorking] = useState(false);
  const busy = useRef(false);
  const firstPick = useRef<string | null>(null);
  const choice = useRef(0);
  const mounted = useRef(true);
  const adjustBlocked = useWorkAreaBlocked('adjust');
  const moveBlocked = useWorkAreaBlocked('movement');
  const contents = useLocationContents(shelf?.id);
  const permissions = useWorkPermissions();
  const adjust = useAdjustStock();
  const { toast, show } = useToast();
  const [adjusting, setAdjusting] = useState<Adjusting | null>(null);
  const [adjustError, setAdjustError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const sending = useRef(false);
  const editable =
    permissions.data !== undefined && permissions.data.stockAdjust !== false;
  const locked = adjustBlocked || moveBlocked;

  useEffect(() => {
    mounted.current = true;

    return () => {
      mounted.current = false;
    };
  }, []);

  const loaded =
    shelf !== null && contents.data?.locationId === shelf.id
      ? contents.data
      : null;
  const rows = (loaded?.items ?? []).filter(
    (item) => item.stockState === 'ON_HAND' && item.quantity > 0
  );
  const current = rows.find((row) => row.skuId === picked?.skuId) ?? null;

  useEffect(() => {
    if (!loaded || firstPick.current !== loaded.locationId) return;

    firstPick.current = null;
    const first = rows[0];
    if (first && !rows.some((row) => row.skuId === picked?.skuId))
      setPicked(pickedOf(first));
  }, [loaded, rows, picked]);

  const fail = (text: string) => {
    setAlert(text);
    signal('error');
  };

  const open = (next: Shelf) => {
    firstPick.current = next.id;
    setShelf(next);
    setMeta(`찾기 · 선반 ${next.code}을 찍었어요`);
  };

  const onScan = async (raw: string) => {
    const code = raw.trim();
    if (!code || busy.current || adjusting || !warehouseId) {
      signal('error');

      return;
    }

    busy.current = true;
    setWorking(true);
    setAlert(null);
    const mine = ++choice.current;
    try {
      const found = await resolveFindCode(api, warehouseId, code);
      if (!mounted.current || mine !== choice.current) return;

      if (found.kind === 'failed') {
        fail(
          found.step === 'shelf'
            ? '선반을 찾지 못했어요 · 다시 찍어 주세요'
            : '상품을 확인하지 못했어요 · 다시 찍어 주세요'
        );

        return;
      }

      if (found.kind === 'none') {
        fail('찾지 못했어요 · 다시 찍어 주세요');

        return;
      }

      if (found.kind === 'shelf') open({ id: found.id, code: found.code });
      else {
        firstPick.current = null;
        setPicked({
          skuId: found.item.id,
          name: found.item.name,
          imageFileIds: found.item.imageFileIds ?? [],
        });
        setMeta(`찾기 · 상품 ${found.item.name}을 찍었어요`);
      }
      signal('success');
    } finally {
      busy.current = false;
      if (mounted.current) setWorking(false);
    }
  };
  const scanRef = useRef(onScan);
  scanRef.current = onScan;
  useScanner(
    useCallback(
      (event: { code: string }) => void scanRef.current(event.code),
      []
    )
  );

  const moveTo = (step: number) => {
    if (rows.length === 0) return;

    const index = rows.findIndex((row) => row.skuId === current?.skuId);
    const next =
      index < 0
        ? rows[0]
        : rows[Math.max(0, Math.min(rows.length - 1, index + step))];
    setPicked(pickedOf(next));
  };

  const startAdjust = (row: LocationContentItem) => {
    if (!editable || locked || !shelf) {
      signal('error');

      return;
    }

    setPicked(pickedOf(row));
    setAdjustError(null);
    setAdjusting({ row, from: row.quantity });
  };

  const saveAdjust = async (to: number, reason: string) => {
    if (!adjusting || !shelf || !warehouseId || sending.current) return;

    const { row, from } = adjusting;
    sending.current = true;
    setSaving(true);
    setAdjustError(null);
    try {
      await adjust.mutateAsync({
        skuId: row.skuId,
        warehouseId,
        locationId: shelf.id,
        delta: to - from,
        reason,
        expectedQuantity: from,
        idempotencyKey: crypto.randomUUID(),
        summary: workSummary([{ name: row.skuName, quantity: to - from }]),
      });
      if (!mounted.current) return;

      setAdjusting(null);
      show(`${row.skuName} ${shelf.code} ${to}개로 고쳤어요`);
      signal('success');
    } catch (error) {
      if (!mounted.current) return;

      signal('error');
      if (
        error instanceof ApiError &&
        error.code === 'STOCK_QUANTITY_CHANGED'
      ) {
        const fresh = await contents.refetch();
        if (!mounted.current) return;

        const now =
          fresh.data?.items.find(
            (item) => item.skuId === row.skuId && item.stockState === 'ON_HAND'
          )?.quantity ?? 0;
        setAdjusting({ row, from: now });
        setAdjustError(
          `그사이 수가 ${now}개로 바뀌었어요 · 다시 확인해 주세요`
        );

        return;
      }

      setAdjustError(adjustRejection(error));
    } finally {
      sending.current = false;
      if (mounted.current) setSaving(false);
    }
  };

  useHumanKeys((key: string) => {
    if (key === 'ArrowUp' || key === 'ArrowDown')
      moveTo(key === 'ArrowUp' ? -1 : 1);
    else if (key === 'Enter' && current) startAdjust(current);
  });

  const actions: StationAction[] = [
    { ...FIND_ACTIONS.move, enabled: false, run: () => undefined },
    { ...FIND_ACTIONS.label, enabled: false, run: () => undefined },
    { ...FIND_ACTIONS.shelfLabel, enabled: false, run: () => undefined },
    { ...FIND_ACTIONS.count, enabled: false, run: () => undefined },
  ];
  useStationActions(actions);
  useStationKeyHints(KEY_HINTS);
  useShowActions([
    FIND_ACTIONS.move.id,
    FIND_ACTIONS.label.id,
    FIND_ACTIONS.shelfLabel.id,
    FIND_ACTIONS.count.id,
  ]);

  if (!isSet) {
    return (
      <p className="rounded-xl border border-[#e4e4e7] bg-white px-6 py-5 text-sm text-[#71717a]">
        창고를 먼저 선택해 주세요.
      </p>
    );
  }

  const total = rows.reduce((sum, row) => sum + row.quantity, 0);
  const [moveAction, labelAction, shelfLabelAction, countAction] = actions;

  return (
    <section
      aria-label="찾기"
      aria-busy={working || locked}
      className="h-full min-h-0"
    >
      <WorkFrame
        scan={<ScanField placeholder="상품이나 선반 바코드를 스캔해 주세요" />}
        meta={meta}
        sentence={
          <div className="flex flex-col gap-2">
            <WorkSentence>상품이나 선반을 찍으세요</WorkSentence>
            {alert ? (
              <p
                role="alert"
                className="text-base font-semibold text-[#b91c1c]"
              >
                {alert}
              </p>
            ) : null}
          </div>
        }
        list={
          <section className="flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border border-[#e4e4e7] bg-white">
            {shelf ? (
              <>
                <div className="flex shrink-0 items-baseline justify-between gap-4 border-b border-[#e4e4e7] px-[22px] py-4">
                  <h3 className="text-[15px] font-semibold text-[#3f3f46]">
                    <span>{`${shelf.code}에 있는 상품`}</span>
                    {editable ? (
                      <span className="ml-2 text-xs font-normal text-[#71717a]">
                        · 숫자를 누르면 고칠 수 있어요
                      </span>
                    ) : null}
                  </h3>
                  <div className="whitespace-nowrap">
                    <strong
                      data-testid="shelf-total"
                      className="text-4xl font-black tracking-tight tabular-nums"
                    >
                      {total}
                    </strong>
                    <span className="ml-1 text-lg font-bold text-[#52525b]">
                      {`개 · ${rows.length}종`}
                    </span>
                  </div>
                </div>
                {contents.isError ? (
                  <p className="px-[22px] py-6 text-base text-[#b91c1c]">
                    선반의 상품을 불러오지 못했어요
                  </p>
                ) : !loaded ? (
                  <p className="px-[22px] py-6 text-base text-[#52525b]">
                    불러오는 중이에요
                  </p>
                ) : rows.length === 0 ? (
                  <p className="px-[22px] py-6 text-base text-[#52525b]">
                    이 선반은 비어 있어요
                  </p>
                ) : null}
                <ol
                  aria-label="선반의 상품"
                  className="min-h-0 flex-1 list-none overflow-auto"
                >
                  {rows.map((row) => (
                    <ShelfLine
                      key={row.skuId}
                      row={row}
                      now={row.skuId === current?.skuId}
                      onSelect={() => setPicked(pickedOf(row))}
                      onEdit={editable ? () => startAdjust(row) : undefined}
                      editLocked={locked}
                    />
                  ))}
                </ol>
              </>
            ) : (
              <p className="px-[22px] py-6 text-base text-[#52525b]">
                선반을 찍으면 그 선반의 상품이 나와요
              </p>
            )}
          </section>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2.5 print:hidden">
            {[shelfLabelAction, countAction].map((action) => (
              <ActionButton key={action.id} action={action} />
            ))}
          </div>
        }
        side={
          <section
            aria-label="고른 상품"
            className="flex min-h-0 flex-1 flex-col gap-3 overflow-auto rounded-xl border border-[#e4e4e7] bg-white p-6"
          >
            <h3 className="text-[15px] font-semibold text-[#3f3f46]">
              고른 상품
            </h3>
            {picked && warehouseId ? (
              <SelectedSku
                key={picked.skuId}
                picked={picked}
                warehouseId={warehouseId}
                shelfId={shelf?.id ?? null}
                onOpen={(next) => {
                  choice.current += 1;
                  open(next);
                }}
              />
            ) : (
              <p className="text-base text-[#52525b]">
                상품을 찍으면 어느 선반에 몇 개 있는지 나와요
              </p>
            )}
            {picked ? (
              <div className="mt-auto flex flex-col gap-2.5">
                <button
                  type="button"
                  disabled={!moveAction.enabled}
                  onClick={moveAction.run}
                  className="flex h-14 items-center justify-center gap-2 rounded-xl bg-[#1d4ed8] text-lg font-black text-white disabled:bg-[#a1a1aa]"
                >
                  {moveAction.label}
                  <KeyTag>{moveAction.key}</KeyTag>
                </button>
                <ActionButton action={labelAction} />
              </div>
            ) : null}
          </section>
        }
      />
      {adjusting && shelf ? (
        <AdjustDialog
          key={adjusting.from}
          name={adjusting.row.skuName}
          shelfCode={shelf.code}
          from={adjusting.from}
          saving={saving}
          error={adjustError}
          onCancel={() => {
            if (!sending.current) setAdjusting(null);
          }}
          onSave={(to, reason) => void saveAdjust(to, reason)}
        />
      ) : null}
      {toast}
    </section>
  );
}

function SelectedSku({
  picked,
  warehouseId,
  shelfId,
  onOpen,
}: {
  picked: Picked;
  warehouseId: string;
  shelfId: string | null;
  onOpen(shelf: Shelf): void;
}) {
  const stock = useSkuWarehouseStock(picked.skuId, warehouseId);
  const places = (stock.data?.details ?? []).filter(
    (row) => row.stockState === 'ON_HAND' && row.quantity > 0
  );
  const total = places.reduce((sum, row) => sum + row.quantity, 0);

  return (
    <>
      <ItemPhoto
        fileIds={picked.imageFileIds}
        emptyTestId="picked-photo-empty"
        className="aspect-[4/3] max-h-[220px] w-full min-h-0 rounded-xl"
      />
      <strong className="text-xl leading-snug font-black break-keep">
        {picked.name}
      </strong>
      {stock.isError ? (
        <p className="text-base text-[#b91c1c]">재고를 불러오지 못했어요</p>
      ) : !stock.data ? (
        <p className="text-base text-[#52525b]">불러오는 중이에요</p>
      ) : (
        <>
          <p className="text-[15px] text-[#3f3f46]">
            {`모두 ${total}개 · 선반 ${places.length}곳`}
          </p>
          <ul className="flex list-none flex-col gap-2">
            {places.map((place) => {
              const here = place.locationId === shelfId;

              return (
                <li key={place.locationId}>
                  <button
                    type="button"
                    onClick={() =>
                      onOpen({ id: place.locationId, code: place.locationCode })
                    }
                    className={cn(
                      'flex w-full items-center justify-between rounded-[10px] border border-[#e4e4e7] px-3.5 py-3 text-left',
                      here ? 'bg-[#eceef1]' : 'bg-white'
                    )}
                  >
                    <span className="text-lg font-black text-[#1d4ed8] tabular-nums">
                      {place.locationCode}
                    </span>
                    <span className="text-[15px] text-[#3f3f46]">
                      {here ? '지금 보는 선반 · ' : ''}
                      <b className="text-lg text-[#18181b] tabular-nums">
                        {place.quantity}
                      </b>
                      {' 개'}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </>
  );
}

function ShelfLine({
  row,
  now,
  onSelect,
  onEdit,
  editLocked,
}: {
  row: LocationContentItem;
  now: boolean;
  onSelect(): void;
  onEdit?: () => void;
  editLocked: boolean;
}) {
  const ref = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (now) ref.current?.scrollIntoView?.({ block: 'nearest' });
  }, [now]);

  return (
    <li
      ref={ref}
      data-sku-name={row.skuName}
      aria-current={now ? 'true' : undefined}
      onClick={onSelect}
      className={cn(
        'flex cursor-pointer items-center gap-4 border-b border-[#f0f0f1] px-[22px] py-3 last:border-b-0',
        now && 'rounded-lg border-2 border-[#18181b]'
      )}
    >
      <ItemPhoto
        fileIds={row.imageFileIds ?? []}
        emptyTestId="line-photo-empty"
        className="h-[72px] w-[72px] flex-none rounded-lg"
      />
      <button type="button" className="min-w-0 flex-1 text-left">
        <strong className="block text-lg leading-snug font-bold">
          {row.skuName}
        </strong>
        <span className="text-sm text-[#3f3f46] tabular-nums">
          {row.barcode ?? row.skuCode}
        </span>
      </button>
      {onEdit ? (
        <button
          type="button"
          data-col="count"
          aria-label={`${row.skuName} ${row.quantity}개 고치기`}
          disabled={editLocked}
          onClick={(event) => {
            event.stopPropagation();
            onEdit();
          }}
          className="rounded-[10px] border border-[#d4d4d8] px-3 py-1 text-3xl font-black whitespace-nowrap tabular-nums disabled:opacity-40"
        >
          {row.quantity}
          <span className="ml-1 text-lg font-bold text-[#52525b]">개</span>
        </button>
      ) : (
        <div
          data-col="count"
          className="text-3xl font-black whitespace-nowrap tabular-nums"
        >
          {row.quantity}
          <span className="ml-1 text-lg font-bold text-[#52525b]">개</span>
        </div>
      )}
    </li>
  );
}

function ActionButton({ action }: { action: StationAction }) {
  return (
    <button
      type="button"
      disabled={!action.enabled}
      onClick={action.run}
      className="flex items-center justify-center gap-2 rounded-[10px] border border-[#d4d4d8] bg-white px-4 py-3 text-[15px] font-bold whitespace-nowrap text-[#18181b] disabled:opacity-40"
    >
      {action.label}
      <KeyTag>{action.key}</KeyTag>
    </button>
  );
}

function KeyTag({ children }: { children: string }) {
  return (
    <span className="rounded border border-current px-1.5 text-xs font-semibold opacity-70">
      {children === 'Escape' ? 'Esc' : children}
    </span>
  );
}

export function FindWork() {
  const { warehouseId } = useWarehouse();

  return <FindContent key={warehouseId ?? 'no-warehouse'} />;
}
