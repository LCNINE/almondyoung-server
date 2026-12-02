'use client';

import { memo, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  Notice,
  NoticeLine,
} from '@/features/order/history/components/list/list-dialog';
import { usePermissionCheck } from '@/hooks/use-permission';
import type { ProductSource } from '@/lib/api/domains/orders/order-inputs.client';
import { getServerDenyMessage } from '@/lib/api/server-error';
import { useCreateSalesOrder } from '@/lib/services/orders';
import {
  useCreateOrderInputBatch,
  useExistingOrderNos,
  useManualOrderVendors,
  useProductMatches,
  useRefreshOrderInputs,
  useSaveOrderColumnMapping,
  useSaveProductMatches,
} from '@/lib/services/orders/order-inputs';
import { useVariantsBatch } from '@/lib/services/products';
import type { CreateSalesOrderDto } from '@/lib/types/dto/orders';
import { cn } from '@/lib/utils/ui';
import { findAddedOrderId } from '../add-window/finish-added-order';
import { ProductPicker } from '../add-window/product-picker';
import { ColumnMappingDialog } from '../column-mapping';
import { todayKst } from '../input-links';
import {
  INPUT_BUTTON,
  INPUT_BUTTON_LARGE,
  INPUT_BUTTON_PRIMARY,
  INPUT_FIELD,
  INPUT_TABLE,
  InputFrame,
  InputRow,
  InputRows,
  LoadFailed,
} from '../input-ui';
import { isUuid } from '../lib/manual-order';
import {
  amountOf,
  judgeOrders,
  orderNosOf,
  readOrders,
  sourceKey,
  sourceOf,
  sourcesOf,
  type JudgedOrder,
  type JudgedRow,
  type ProductState,
} from './order-sheet';
import { readSheet, SheetReadError, type SheetRow } from './read-sheet';
import { saveOrders, type SaveResult } from './save-orders';
import { AlreadyInDialog } from '../already-in-dialog';
import {
  ORDER_CONFLICT_TITLE,
  uploadConflictText,
  type ManualOrderConflict,
} from '../lib/order-conflict';
import { useOperatorNames } from '@/features/order/fulfillments/detail/operation-operator';
import { useLeaveWarning } from './use-leave-warning';

const COLUMNS = [52, 130, 90, 0, 0, 60, 100, 170];
const MAX_BYTES = 20 * 1024 * 1024;

type Loaded = { id: number; name: string; sheet: SheetRow[] };
type Picked = ProductSource & { variantId: string };

const variantLabel = (variant: {
  masterName: string;
  optionLabel?: string;
  variantName?: string;
}) => {
  const option = variant.optionLabel || variant.variantName;

  return option && option !== variant.masterName
    ? `${variant.masterName} / ${option}`
    : variant.masterName;
};

export default function OrderUploadTemplate({
  initialVendorId,
}: {
  initialVendorId: string;
}) {
  const vendors = useManualOrderVendors();
  const create = useCreateSalesOrder();
  const createBatch = useCreateOrderInputBatch();
  const saveMatches = useSaveProductMatches();
  const refreshInputs = useRefreshOrderInputs();
  const { canRun } = usePermissionCheck();
  const canSave = canRun(
    useCreateSalesOrder,
    useCreateOrderInputBatch,
    useSaveProductMatches
  );

  const [vendorId, setVendorId] = useState(initialVendorId);
  const [date, setDate] = useState(() => todayKst());
  const [loaded, setLoaded] = useState<Loaded | null>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState('');
  const [picks, setPicks] = useState<ReadonlyMap<string, Picked>>(new Map());
  const [picking, setPicking] = useState<ProductSource | null>(null);
  const [keep, setKeep] = useState(true);
  const [batchId, setBatchId] = useState<string | null>(null);
  const [results, setResults] = useState<ReadonlyMap<string, SaveResult>>(
    new Map()
  );
  const [saving, setSaving] = useState<{ done: number; total: number } | null>(
    null
  );
  const [finished, setFinished] = useState(false);
  const [conflictNotice, setConflictNotice] = useState<{
    conflicts: (ManualOrderConflict | null)[];
    sent: number;
    saved: number;
  } | null>(null);
  const conflictNameOf = useOperatorNames(
    conflictNotice?.conflicts.map((conflict) => conflict?.createdBy) ?? []
  );
  const [mappingOpen, setMappingOpen] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const loadId = useRef(0);
  const savingRef = useRef(false);
  const active = useRef(true);

  useEffect(() => {
    active.current = true;

    return () => {
      active.current = false;
    };
  }, []);
  useLeaveWarning(saving !== null);

  const activeVendors = (vendors.data ?? []).filter((v) => v.isActive);
  const vendor = activeVendors.find((v) => v.id === vendorId);
  const mapping = vendor?.columnMapping ?? null;
  const today = todayKst();

  const { orders, problem: sheetProblem } = useMemo(
    () =>
      loaded && mapping
        ? readOrders(loaded.sheet, mapping, today)
        : { orders: [], problem: null },
    [loaded, mapping, today]
  );
  const sources = useMemo(() => sourcesOf(orders), [orders]);
  const orderNos = useMemo(() => orderNosOf(orders), [orders]);
  const fileKey = `${loaded?.id ?? 0}:${JSON.stringify(mapping)}`;
  const matches = useProductMatches(vendor?.id ?? '', fileKey, sources);
  const existing = useExistingOrderNos(vendor?.id ?? '', fileKey, orderNos);
  const existingNos = useMemo(() => new Set(existing.data), [existing.data]);
  // 조회에 실패해도 저장할 때 서버가 같은 번호를 막는다
  const checkingExisting =
    orderNos.length > 0 && !existing.isSuccess && !existing.isError;
  const isDuplicate = (order: JudgedOrder) => {
    const result = results.get(order.key);

    return result
      ? result.status === 'duplicate'
      : existingNos.has(order.orderNo);
  };
  const matched = useMemo(
    () =>
      new Map(
        (matches.data ?? []).flatMap((match) =>
          match.variantId && isUuid(match.variantId)
            ? [[sourceKey(match), match.variantId] as const]
            : []
        )
      ),
    [matches.data]
  );
  const matchedIds = useMemo(
    () => [...new Set(matched.values())].sort(),
    [matched]
  );
  const pickedIds = useMemo(
    () => [...new Set([...picks.values()].map((p) => p.variantId))].sort(),
    [picks]
  );
  const matchedVariants = useVariantsBatch(matchedIds);
  const pickedVariants = useVariantsBatch(pickedIds);

  const judged = useMemo(() => {
    const productOf = (source: ProductSource): ProductState => {
      const key = sourceKey(source);
      const picked = picks.get(key)?.variantId;
      const variantId = picked ?? matched.get(key);
      const variants = picked ? pickedVariants.data : matchedVariants.data;

      if (!variantId) {
        return matches.isSuccess
          ? { kind: 'need', text: '상품 선택 필요' }
          : { kind: 'checking' };
      }

      if (!variants) {
        return { kind: 'checking' };
      }

      const variant = variants.get(variantId);

      return variant
        ? { kind: 'ok', variantId, label: variantLabel(variant) }
        : { kind: 'need', text: '판매 중이 아닌 상품' };
    };

    return judgeOrders(orders, { productOf, vendorId, date, today });
  }, [
    orders,
    picks,
    matched,
    matches.isSuccess,
    matchedVariants.data,
    pickedVariants.data,
    vendorId,
    date,
    today,
  ]);
  // 앞서 응답을 못 받은 주문은 그때 보낸 내용 그대로 다시 보낸다
  const targets = judged.flatMap((order) => {
    const result = results.get(order.key);

    if (result?.status === 'saved' || isDuplicate(order)) {
      return [];
    }

    if (result?.status === 'unknown') {
      return [{ key: order.key, payload: result.payload, retry: true }];
    }

    return order.payload && !checkingExisting
      ? [{ key: order.key, payload: order.payload, retry: false }]
      : [];
  });
  const rows = judged.flatMap((order) =>
    order.judged.map((row) =>
      viewOf(row, results.get(order.key), order, {
        duplicate: isDuplicate(order),
        checking: checkingExisting,
      })
    )
  );
  const countOf = (kind: RowView['kind']) =>
    rows.filter((row) => row.kind === kind).length;
  const savedCount = [...results.values()].filter(
    (result) => result.status === 'saved'
  ).length;
  const duplicateCount = judged.filter(isDuplicate).length;
  const left = judged.length - savedCount - duplicateCount;
  const started = results.size > 0;

  const reset = () => {
    loadId.current += 1;
    setLoaded(null);
    setReading(false);
    setProblem('');
    setPicks(new Map());
    setPicking(null);
    setBatchId(null);
    setResults(new Map());
    setFinished(false);
  };

  const load = async (file: File) => {
    if (savingRef.current) {
      return;
    }

    reset();

    const id = loadId.current;

    if (file.size > MAX_BYTES) {
      setProblem('파일이 너무 큽니다. 20MB 이하로 나눠 주세요.');

      return;
    }

    setReading(true);

    try {
      const data = await file.arrayBuffer();

      if (id === loadId.current) {
        setLoaded({ id, name: file.name, sheet: readSheet(data, file.name) });
      }
    } catch (error) {
      if (id === loadId.current) {
        setProblem(
          error instanceof SheetReadError
            ? error.message
            : '파일을 읽지 못했습니다. 다시 선택해 주세요.'
        );
      }
    } finally {
      if (id === loadId.current) {
        setReading(false);
      }
    }
  };

  const save = async () => {
    if (savingRef.current || !loaded || targets.length === 0) {
      return;
    }

    savingRef.current = true;
    setProblem('');
    setFinished(false);
    setSaving({ done: 0, total: targets.length });

    try {
      const chosen = [...picks.values()].filter((pick) =>
        pickedVariants.data?.has(pick.variantId)
      );

      if (keep && chosen.length > 0) {
        await saveMatches.mutateAsync({ vendorId, items: chosen });
      }

      const batch =
        batchId ??
        (
          await createBatch.mutateAsync({
            vendorId,
            fileName: loaded.name.slice(0, 255),
            totalCount: judged.length - duplicateCount,
          })
        ).id;

      setBatchId(batch);

      const conflicts: (ManualOrderConflict | null)[] = [];
      let saved = 0;

      await saveOrders(
        targets.map((target) => ({
          ...target,
          payload: {
            ...target.payload,
            manualInputBatchId: batch,
          } satisfies CreateSalesOrderDto,
        })),
        {
          create: create.mutateAsync,
          findExisting: (payload) => findAddedOrderId(payload),
          onResult: (key, result) => {
            if (result.status === 'duplicate') {
              conflicts.push(result.conflict);
            }

            if (result.status === 'saved') {
              saved += 1;
            }

            setResults((prev) => new Map(prev).set(key, result));
            setSaving((prev) => prev && { ...prev, done: prev.done + 1 });
          },
          isActive: () => active.current,
        }
      );
      setFinished(true);

      if (conflicts.length > 0) {
        setConflictNotice({ conflicts, sent: targets.length, saved });
      }
    } catch (error) {
      setProblem(
        getServerDenyMessage(
          error,
          '저장을 시작하지 못했습니다. 다시 눌러 주세요.'
        )
      );
    } finally {
      savingRef.current = false;
      setSaving(null);
      void refreshInputs();
    }
  };

  const chooseFile = () => fileInput.current?.click();

  return (
    <InputFrame title="수동 주문 입력">
      <div className="mb-3.5 text-[13px]">
        <Notice tone="info" title="수동 주문 입력 설명">
          <NoticeLine>
            판매처에서 받은 발주서 파일을 그대로 올려 주세요. (xlsx, xls, csv)
          </NoticeLine>
          <NoticeLine>
            열 위치가 다르면 주문서엑셀설정에서 판매처별로 맞춰 주세요.
          </NoticeLine>
        </Notice>
      </div>
      {vendors.isError && (
        <LoadFailed
          message="판매처를 불러오지 못했습니다."
          onRetry={() => void vendors.refetch()}
        />
      )}
      <InputRows>
        <InputRow label="판매처">
          <select
            aria-label="판매처"
            className={cn(INPUT_FIELD, 'w-[180px]')}
            value={vendor ? vendorId : ''}
            disabled={saving !== null}
            onChange={(e) => {
              reset();
              setVendorId(e.target.value);
            }}
          >
            <option value="">선택해 주세요</option>
            {activeVendors.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name}
              </option>
            ))}
          </select>
          {canRun(useSaveOrderColumnMapping) && (
            <button
              type="button"
              className={INPUT_BUTTON}
              disabled={saving !== null || started}
              onClick={() => setMappingOpen(true)}
            >
              주문서엑셀설정
            </button>
          )}
          {vendor && !mapping && (
            <span role="alert" className="font-bold text-[#b3261e]">
              열 설정이 없습니다. 주문서엑셀설정을 먼저 저장해 주세요.
            </span>
          )}
        </InputRow>
        <InputRow label="주문일자">
          <input
            type="date"
            aria-label="주문일자"
            className={INPUT_FIELD}
            max={today}
            value={date}
            disabled={saving !== null}
            onChange={(e) => setDate(e.target.value || todayKst())}
          />
          {mapping?.columns.orderDate && (
            <span>파일에 주문일자가 있으면 그 날짜로 저장합니다.</span>
          )}
        </InputRow>
        <InputRow label="발주서 엑셀파일">
          <input
            ref={fileInput}
            type="file"
            accept=".xlsx,.xls,.csv"
            className="hidden"
            aria-label="발주서 엑셀파일"
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = '';

              if (file) {
                void load(file);
              }
            }}
          />
          <button
            type="button"
            className={INPUT_BUTTON}
            disabled={!mapping || saving !== null}
            onClick={chooseFile}
          >
            파일 선택
          </button>
          <span className="break-all">
            {reading ? '읽는 중입니다.' : (loaded?.name ?? '선택된 파일 없음')}
          </span>
        </InputRow>
      </InputRows>

      {(problem || sheetProblem) && (
        <p
          role="alert"
          className="mt-3 border border-[#ebccd1] bg-[#f2dede] px-3.5 py-2.5 text-[#8c2f2d]"
        >
          {problem || sheetProblem}
        </p>
      )}
      {!loaded && !reading && !problem && (
        <p className="py-[60px] text-center">
          파일을 선택하면 저장하기 전에 내용을 먼저 보여 줍니다.
        </p>
      )}
      {matches.isError && (
        <LoadFailed
          message="저장된 상품 매칭을 불러오지 못했습니다."
          onRetry={() => void matches.refetch()}
        />
      )}
      {existing.isError && (
        <LoadFailed
          message="이미 있는 주문을 확인하지 못했습니다."
          onRetry={() => void existing.refetch()}
        />
      )}
      {(matchedVariants.isError || pickedVariants.isError) && (
        <LoadFailed
          message="상품을 확인하지 못했습니다."
          onRetry={() => {
            void matchedVariants.refetch();
            void pickedVariants.refetch();
          }}
        />
      )}

      {finished && (
        <>
          <div
            role="status"
            className="mt-[22px] border border-[#bce8f1] bg-[#eef7fb] p-[22px] text-center leading-6"
          >
            <b className="block text-[15px]">
              주문 {savedCount.toLocaleString('ko-KR')}건을 저장했습니다.
            </b>
            {duplicateCount > 0 && (
              <span className="block">
                이미 있는 주문 {duplicateCount.toLocaleString('ko-KR')}건은
                건너뛰었습니다.
              </span>
            )}
            {left > 0 && (
              <span className="block">
                저장 안 된 {left.toLocaleString('ko-KR')}건은 아래에서 이어서
                저장하거나 차수별 입력리스트에서 다시 올릴 수 있습니다.
              </span>
            )}
          </div>
          <div className="flex flex-wrap justify-center gap-1.5 py-4">
            <Link
              href="/order/input/rounds"
              className={cn(INPUT_BUTTON_PRIMARY, INPUT_BUTTON_LARGE)}
            >
              차수별 입력리스트
            </Link>
            <Link
              href="/order/input"
              className={cn(INPUT_BUTTON, INPUT_BUTTON_LARGE)}
            >
              주문 입력
            </Link>
            <button
              type="button"
              className={cn(INPUT_BUTTON, INPUT_BUTTON_LARGE)}
              onClick={chooseFile}
            >
              다른 파일 올리기
            </button>
          </div>
        </>
      )}

      {rows.length > 0 && !(finished && left === 0) && (
        <>
          <div className="flex flex-wrap items-center gap-2 pt-[18px] pb-2.5">
            <b className="text-[14px]">입력 전 확인</b>
            <span>전체 {rows.length.toLocaleString('ko-KR')}행</span>
            <span>
              저장할 수 있음 <b>{targets.length.toLocaleString('ko-KR')}</b>
            </span>
            <span>
              상품 선택 필요 <b>{countOf('need')}</b>
            </span>
            <span>
              이미 있는 주문 <b>{duplicateCount.toLocaleString('ko-KR')}</b>
            </span>
            <span>
              확인 필요 <b>{countOf('bad')}</b>
            </span>
          </div>
          <div className="max-h-[70vh] overflow-auto">
            <table
              className={cn(
                INPUT_TABLE,
                'min-w-[1080px] [&_td]:h-11 [&_th]:sticky [&_th]:top-0 [&_th]:z-10 [&_th]:h-11'
              )}
            >
              <colgroup>
                {COLUMNS.map((width, i) => (
                  <col key={i} style={width ? { width } : undefined} />
                ))}
              </colgroup>
              <thead>
                <tr>
                  <th>행</th>
                  <th>주문번호</th>
                  <th>받는 분</th>
                  <th>발주서 상품명 / 옵션</th>
                  <th>우리 상품</th>
                  <th>수량</th>
                  <th>금액</th>
                  <th>상태</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((view) => (
                  <UploadRow
                    key={view.judged.row.rowNo}
                    {...view}
                    disabled={saving !== null}
                    onPick={setPicking}
                  />
                ))}
              </tbody>
            </table>
          </div>
          <label className="flex w-fit items-center gap-1.5 py-3">
            <input
              type="checkbox"
              checked={keep}
              disabled={saving !== null}
              onChange={(e) => setKeep(e.target.checked)}
            />
            선택한 상품을 이 판매처의 다음 주문에도 적용
          </label>
          <div className="flex justify-center gap-1.5 py-2">
            {canSave && (
              <button
                type="button"
                className={cn(INPUT_BUTTON_PRIMARY, INPUT_BUTTON_LARGE)}
                disabled={saving !== null || targets.length === 0}
                onClick={() => void save()}
              >
                {saving
                  ? `저장 중 ${saving.done} / ${saving.total}`
                  : `저장할 수 있는 ${targets.length.toLocaleString('ko-KR')}건 저장`}
              </button>
            )}
            <Link
              href="/order/input"
              className={cn(INPUT_BUTTON, INPUT_BUTTON_LARGE)}
            >
              목록으로
            </Link>
          </div>
        </>
      )}

      {picking && (
        <ProductPicker
          multi={false}
          initialKeyword={picking.sourceName}
          onPick={([pick]) => {
            setPicks((prev) =>
              new Map(prev).set(sourceKey(picking), {
                ...picking,
                variantId: pick.variantId,
              })
            );
            setPicking(null);
          }}
          onClose={() => setPicking(null)}
        />
      )}
      {mappingOpen && (
        <ColumnMappingDialog
          initialVendorId={vendorId}
          onClose={() => setMappingOpen(false)}
        />
      )}
      {conflictNotice && (
        <AlreadyInDialog
          title={ORDER_CONFLICT_TITLE}
          {...uploadConflictText(
            conflictNotice.conflicts,
            conflictNotice,
            conflictNameOf,
            new Date()
          )}
          onClose={() => setConflictNotice(null)}
        />
      )}
    </InputFrame>
  );
}

type RowView = {
  kind: JudgedRow['state'] | SaveResult['status'];
  text: string;
  /** 저장했거나 보낸 내용을 다시 보내야 해서 고칠 수 없는 행 */
  locked: boolean;
  judged: JudgedRow;
};

const TONE: Record<RowView['kind'], string> = {
  ok: 'text-[#00427a]',
  saved: 'text-[#00427a]',
  duplicate: 'text-[#666]',
  checking: 'text-[#666]',
  wait: 'text-[#666]',
  need: 'font-bold text-[#b3261e]',
  bad: 'font-bold text-[#b3261e]',
  failed: 'font-bold text-[#b3261e]',
  unknown: 'font-bold text-[#b3261e]',
};

const UploadRow = memo(function UploadRow({
  kind,
  text,
  locked,
  judged: { row, product },
  disabled,
  onPick,
}: RowView & {
  disabled: boolean;
  onPick: (source: ProductSource) => void;
}) {
  return (
    <tr>
      <td>{row.rowNo}</td>
      <td className="break-all">{row.orderNo}</td>
      <td>{row.recipientName}</td>
      <td>{[row.productName, row.optionName].filter(Boolean).join(' / ')}</td>
      <td>
        {product.kind === 'ok' && (
          <span className="mr-1.5">{product.label}</span>
        )}
        {product.kind === 'checking' && '확인 중'}
        {product.kind !== 'checking' && row.productName && !locked && (
          <button
            type="button"
            aria-label={`${row.rowNo}행 우리 상품 선택`}
            className={INPUT_BUTTON}
            disabled={disabled}
            onClick={() => onPick(sourceOf(row))}
          >
            {product.kind === 'ok' ? '변경' : '상품 선택'}
          </button>
        )}
      </td>
      <td>{row.quantity}</td>
      <td className="text-right!">{amountOf(row).toLocaleString('ko-KR')}원</td>
      <td className={TONE[kind]}>{text}</td>
    </tr>
  );
});

function viewOf(
  judged: JudgedRow,
  result: SaveResult | undefined,
  order: JudgedOrder,
  existing: { duplicate: boolean; checking: boolean }
): RowView {
  if (existing.duplicate) {
    return {
      kind: 'duplicate',
      text: '이미 있는 주문 (건너뜀)',
      locked: true,
      judged,
    };
  }

  switch (result?.status) {
    case 'saved':
      return { kind: 'saved', text: '저장했습니다', locked: true, judged };
    case 'unknown':
      return {
        kind: 'unknown',
        text: '결과 미확인 (다시 저장해 주세요)',
        locked: true,
        judged,
      };
    case 'failed':
      return {
        kind: 'failed',
        text: order.payload ? result.message : judged.text,
        locked: false,
        judged,
      };
    default:
      if (existing.checking && judged.state === 'ok') {
        return {
          kind: 'checking',
          text: '이미 있는 주문인지 확인 중',
          locked: false,
          judged,
        };
      }

      return { kind: judged.state, text: judged.text, locked: false, judged };
  }
}
