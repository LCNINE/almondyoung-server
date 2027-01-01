'use client';

import { DirectDeliveryAwaitingLine } from '@/features/order/one-order-direct/direct-delivery-awaiting-line';
import {
  type ReactNode,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { ConsolidationSheet } from '@/features/order/fulfillments/detail/consolidation-sheet';
import { defaultWarehouseId } from '@/features/order/consolidation/board-model';
import { parseServerError } from '@/lib/api/server-error';
import { useCan, usePermissionCheck } from '@/hooks/use-permission';
import { permissionLabel } from '@/lib/auth/permission-labels';
import { useWarehouses } from '@/lib/services/inventory/queries';
import {
  createIdempotentCommand,
  getServerDenyMessage,
  useOutboundPreparationSummary,
  useSplitUnreservedMany,
} from '@/lib/services/orders';
import type {
  PreparationBucket,
  PreparationKind,
  PreparationShipmentDto,
} from '@/lib/types/dto/fulfillment';
import {
  methodsForStrategies,
  PICKING_METHOD_LABELS,
  type PickingMethod,
} from '@/lib/utils/picking-method';
import {
  bulkSelectableShipments,
  SELECTABLE_BUCKETS,
  locatePreparationTarget,
  PREPARATION_BATCH_LIMIT,
  preparationAddress,
  preparationTargetNotice,
} from '../preparation-model';
import {
  BUCKET_LABELS,
  BucketTable,
  type PreparationView,
} from '../components/bucket-table';
import { AllBoxesList } from '../components/all-boxes-list';
import Link from 'next/link';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { BucketList } from '../components/bucket-list';
import { PrepareDialog } from '../components/prepare-dialog';
import { SplitConfirmDialog } from '../components/split-confirm-dialog';
import { SplitResultDialog } from '../components/split-result-dialog';
import {
  beforeRangeText,
  chosenSubset,
  defaultSearchForm,
  onlyDay,
  openSearch,
  orderHistoryHref,
  PREPARATION_CHANNELS,
  PREPARATION_PERIODS,
  type PreparationSearchForm,
  searchedHistoryHref,
  searchProblem,
  toPreparationSearch,
  withoutStart,
  withPeriod,
} from '../preparation-search';
import {
  ChannelCountsTable,
  DateCountsTable,
} from '../components/count-tables';
import { SearchResultLine } from '../components/search-result-line';
import { cn } from '@/lib/utils/ui';
import { isUnfilteredPreparation } from '@/lib/services/orders/query-keys';
import {
  retryTransientBulk,
  type PreparationInput,
} from '@/lib/services/orders/outbound-preparation-runner';

const PRINT_VIEWS: ReadonlySet<PreparationBucket> = new Set([
  'ready',
  'partial',
  'unavailable',
]);

const PREPARATION_TABS: { kind: PreparationKind; label: string }[] = [
  { kind: 'general', label: '일반건' },
  { kind: 'apart', label: '별도인쇄건' },
];

// 셀렉트는 빈 값을 못 가지므로 전체를 이 값으로 둔다
const ALL = '__all__';

const FIELD =
  'bg-white max-md:h-10 max-md:w-full max-md:data-[size=default]:h-10';

function ConditionRow({
  label,
  htmlFor,
  wide = false,
  children,
}: {
  label: string;
  htmlFor?: string;
  // 한 줄을 혼자 쓴다
  wide?: boolean;
  children: ReactNode;
}) {
  return (
    <>
      <div className="flex min-h-11 items-center border-b border-[#dfe2e7] bg-[#f5f6f8] px-5 font-semibold max-md:px-2.5 max-md:text-[13px]">
        {htmlFor ? <label htmlFor={htmlFor}>{label}</label> : label}
      </div>
      <div
        className={cn(
          'flex min-h-11 min-w-0 flex-wrap items-center gap-x-3.5 gap-y-1.5 border-b border-[#dfe2e7] px-4 py-1 max-md:px-2 max-md:py-1.5',
          wide && 'md:col-span-3'
        )}
      >
        {children}
      </div>
    </>
  );
}

export default function OutboundPreparationTemplate() {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { data: warehouses = [], isSuccess: warehousesLoaded } =
    useWarehouses();
  // 합포장 결과의 이 상자 송장 발급은 ?warehouseId=&prepare=<상자> 로 들어온다
  const [pickedWarehouse, setPickedWarehouse] = useState(
    () => searchParams.get('warehouseId') ?? ''
  );
  const [target, setTarget] = useState(() => searchParams.get('prepare') ?? '');
  const warehouseId = pickedWarehouse || defaultWarehouseId(warehouses);

  // 처리한 뒤에는 새로고침해도 같은 상자로 다시 열리지 않게 상자만 주소에서 지운다
  const clearTarget = useCallback(
    (nextWarehouseId?: string) => {
      setTarget('');

      const next = preparationAddress(
        pathname,
        searchParams.toString(),
        nextWarehouseId
      );

      if (next) {
        router.replace(next);
      }
    },
    [pathname, router, searchParams]
  );

  return (
    <PreparationWarehouse
      key={warehouseId}
      warehouseId={warehouseId}
      warehouses={warehouses}
      warehousesLoaded={warehousesLoaded}
      initialTarget={target}
      onTargetHandled={clearTarget}
      onWarehouseChange={(id) => {
        clearTarget(id);
        setPickedWarehouse(id);
      }}
    />
  );
}

function PreparationWarehouse({
  warehouseId,
  warehouses,
  warehousesLoaded,
  initialTarget,
  onTargetHandled,
  onWarehouseChange,
}: {
  warehouseId: string;
  warehouses: NonNullable<ReturnType<typeof useWarehouses>['data']>;
  warehousesLoaded: boolean;
  initialTarget: string;
  onTargetHandled: () => void;
  onWarehouseChange: (id: string) => void;
}) {
  const shipmentRead = useCan(['fulfillment.shipment.read']);
  const canRead = shipmentRead.status === 'ready' && shipmentRead.allowed;

  const [target, setTarget] = useState(initialTarget);
  // 입력칸은 검색을 눌러야 내역에 걸린다
  const [form, setForm] = useState(() => defaultSearchForm());
  const [applied, setApplied] = useState(form);
  const [kind, setKind] = useState<PreparationKind>('general');
  const [showChannels, setShowChannels] = useState(false);
  // 넘어온 상자를 찾는 동안에는 두 탭을 다 읽고, 찾으면 그 상자의 탭으로 옮긴다
  const search = target
    ? toPreparationSearch(applied)
    : { ...toPreparationSearch(applied), kind };
  const problem = searchProblem(form);
  const summary = useOutboundPreparationSummary(
    warehouseId,
    canRead,
    'always',
    search
  );
  const split = useSplitUnreservedMany();
  const { canRun } = usePermissionCheck();

  const [pickedMethod, setPickingMethod] =
    useState<PickingMethod>('total_picking');
  const [cartCapacity, setCartCapacity] = useState('');
  const [activeBucket, setActiveBucket] = useState<PreparationView | null>(
    null
  );
  const [selections, setSelections] = useState<
    Partial<Record<PreparationBucket, string[]>>
  >({});
  const [sheetShipmentId, setSheetShipmentId] = useState('');
  const [targetNotice, setTargetNotice] = useState<string | null>(null);
  const holderOptions = summary.data?.holders ?? [];

  // 가려진 상자가 선택된 채 출고 준비로 넘어가지 않게 고른 것을 비운다
  const runSearch = (next: PreparationSearchForm) => {
    setForm(next);
    setApplied(next);
    setSelections({});
  };
  const showHolders = holderOptions.length > 1 || form.holder !== '';

  useEffect(() => {
    if (initialTarget && !target) {
      onTargetHandled();
    }
  }, [initialTarget, target, onTargetHandled]);
  const [preparation, setPreparation] = useState<{
    input: PreparationInput;
    shipments: PreparationShipmentDto[];
    source: 'ready' | 'resume' | 'mergeable';
  } | null>(null);
  const [splitting, setSplitting] = useState(false);
  // 창을 연 때 고른 상자. 열어 둔 사이 새로 들어온 상자는 섞이지 않는다
  const [confirmingSplit, setConfirmingSplit] = useState<string[] | null>(null);
  const [splitDone, setSplitDone] = useState<{
    shipments: PreparationShipmentDto[];
    failedCount: number;
  } | null>(null);
  const splitRunning = useRef(false);
  const splitCommand = useRef<ReturnType<
    typeof createIdempotentCommand<{ shipmentIds: string[] }>
  > | null>(null);

  const methods = methodsForStrategies(
    warehouses.find((warehouse) => warehouse.id === warehouseId)
      ?.supportedPickingStrategies ?? []
  );
  const pickingMethod =
    !methods.includes(pickedMethod) && methods.length === 1
      ? methods[0]
      : pickedMethod;
  const validCapacity =
    pickingMethod !== 'multi_order' ||
    (Number.isInteger(Number(cartCapacity)) && Number(cartCapacity) >= 1);
  const canPrepare = methods.includes(pickingMethod) && validCapacity;
  const busy = splitting || preparation !== null;
  const bucket = summary.data?.buckets.find(
    (entry) => entry.bucket === activeBucket
  );
  const printBuckets =
    summary.data?.buckets.filter((entry) => PRINT_VIEWS.has(entry.bucket)) ??
    [];

  // 넘어온 상자는 최신 요약에서 한 번만 찾는다. 바로 준비할 수 있으면 그 상자만 담은 확인 창을 연다.
  // 피킹 방식은 창고 목록에서 정해지므로 목록이 온 뒤에 판정한다.
  if (
    target &&
    warehousesLoaded &&
    summary.data &&
    !summary.isFetching &&
    !busy
  ) {
    const found = locatePreparationTarget(summary.data, target);

    // 검색 조건에 가려 못 찾았으면 조건을 풀고 한 번 더 찾는다
    if (found.kind === 'missing' && !isUnfilteredPreparation(search)) {
      runSearch(openSearch(form));
    } else {
      setTarget('');
      setTargetNotice(
        preparationTargetNotice(
          found,
          found.kind === 'missing' ? '' : BUCKET_LABELS[found.bucket],
          canPrepare
        )
      );
    }

    if (found.kind !== 'missing') {
      // 확인이 필요한 상자는 일반건 탭에만 줄이 있다
      setKind(
        found.shipment.apartReasons?.length && PRINT_VIEWS.has(found.bucket)
          ? 'apart'
          : 'general'
      );
      setActiveBucket(found.bucket);
      setSelections((previous) => ({
        ...previous,
        [found.bucket]: [found.shipment.shipmentId],
      }));
    }

    if (found.kind === 'prepare' && canPrepare) {
      setPreparation({
        input: {
          warehouseId,
          shipmentIds: [found.shipment.shipmentId],
          pickingMethod,
          cartCapacity:
            pickingMethod === 'multi_order' ? Number(cartCapacity) : undefined,
          now: new Date(),
        },
        shipments: [found.shipment],
        source: found.bucket,
      });
    }
  }

  const selectedIds = (key: PreparationBucket) => {
    const shipments =
      summary.data?.buckets.find((entry) => entry.bucket === key)?.shipments ??
      [];
    const selected = selections[key];

    if (!SELECTABLE_BUCKETS.has(key)) {
      return [];
    }

    // 합칠 주문은 합치는 게 목적이라, 따로 보낼 상자는 사람이 하나씩 고른다.
    // 검색어로 찾았을 때도 이름이 같은 다른 사람의 상자가 섞이므로 미리 고르지 않는다
    return selected === undefined
      ? key === 'mergeable' || search.keyword
        ? []
        : bulkSelectableShipments(shipments).map(
            (shipment) => shipment.shipmentId
          )
      : shipments
          .filter((shipment) => selected.includes(shipment.shipmentId))
          .map((shipment) => shipment.shipmentId);
  };

  const historyHrefOf = (
    row: PreparationView,
    count: number,
    shipments: PreparationShipmentDto[],
    chosen?: string[]
  ) =>
    search.keyword && !chosen
      ? searchedHistoryHref(
          warehouseId,
          row,
          count,
          search,
          shipments.map((shipment) => shipment.shipmentId)
        )
      : orderHistoryHref(warehouseId, row, count, search, chosen);

  const toggle = (id: string, checked: boolean) => {
    if (!activeBucket || activeBucket === 'all') {
      return;
    }

    const ids = selectedIds(activeBucket);

    if (checked && ids.length >= PREPARATION_BATCH_LIMIT) {
      toast.error('한 번에 100건까지 처리할 수 있습니다');

      return;
    }

    setSelections((previous) => ({
      ...previous,
      [activeBucket]: checked
        ? [...ids, id]
        : ids.filter((selected) => selected !== id),
    }));
  };

  const toggleAll = (checked: boolean) => {
    if (!activeBucket || activeBucket === 'all') {
      return;
    }

    const shipments = bucket?.shipments ?? [];
    // 결품으로 돌아온 상자는 하나씩 고른 것이라 전체 선택·해제가 건드리지 않는다
    const returned = new Set(
      shipments
        .filter((shipment) => shipment.shortPick)
        .map((shipment) => shipment.shipmentId)
    );
    const kept = selectedIds(activeBucket).filter((id) => returned.has(id));

    setSelections((previous) => ({
      ...previous,
      [activeBucket]: [
        ...kept,
        ...(checked
          ? bulkSelectableShipments(shipments)
              .slice(0, PREPARATION_BATCH_LIMIT - kept.length)
              .map((shipment) => shipment.shipmentId)
          : []),
      ],
    }));
  };

  const shipmentsOf = (key: PreparationBucket, ids: string[]) =>
    summary.data?.buckets
      .find((entry) => entry.bucket === key)
      ?.shipments.filter((shipment) => ids.includes(shipment.shipmentId)) ?? [];

  const prepare = (
    key: 'ready' | 'resume' | 'mergeable',
    chosen?: PreparationShipmentDto[]
  ) => {
    const ids = chosen
      ? chosen.map((shipment) => shipment.shipmentId)
      : selectedIds(key);

    if (!canPrepare || busy || ids.length === 0) {
      return;
    }

    if (pickingMethod === 'multi_order' && ids.length > Number(cartCapacity)) {
      toast.error(`카트 용량 ${cartCapacity}건까지만 선택할 수 있습니다`);

      return;
    }

    setPreparation({
      input: {
        warehouseId,
        shipmentIds: ids,
        pickingMethod,
        cartCapacity:
          pickingMethod === 'multi_order' ? Number(cartCapacity) : undefined,
        now: new Date(),
      },
      shipments: chosen ?? shipmentsOf(key, ids),
      source: key,
    });
  };

  // 나누면 원본 상자에 예약분이 남아 같은 id 로 완전출고가 된다. 상태는 출고 준비가 상자마다 다시 검사하므로
  // 새 요약을 기다리지 않고 나눈 상자 그대로 확인 창을 연다(목록 첫 페이지 밖에 있어도 빠지지 않는다).
  const prepareSplit = () => {
    if (!splitDone) {
      return;
    }

    const ids = splitDone.shipments.map((shipment) => shipment.shipmentId);

    setSplitDone(null);
    setActiveBucket('ready');
    setSelections((previous) => ({ ...previous, ready: ids }));
    prepare('ready', splitDone.shipments);
  };

  const splitShipments = async (shipmentIds: string[]) => {
    if (
      !canRun(useSplitUnreservedMany) ||
      splitRunning.current ||
      shipmentIds.length === 0
    ) {
      return;
    }

    splitRunning.current = true;
    setSplitting(true);
    // 실패해 다시 눌러도 창에서 뺀 상자가 되살아나지 않는다
    setSelections((previous) => ({ ...previous, partial: shipmentIds }));

    const before = shipmentsOf('partial', shipmentIds);

    if (
      !splitCommand.current ||
      splitCommand.current.data.shipmentIds.join(',') !== shipmentIds.join(',')
    ) {
      splitCommand.current = createIdempotentCommand({ shipmentIds });
    }

    try {
      const command = splitCommand.current;
      const result = await retryTransientBulk(
        (ids) => split.mutateAsync({ ...command, data: { shipmentIds: ids } }),
        shipmentIds,
        (ms) => new Promise((resolve) => setTimeout(resolve, ms))
      );

      splitCommand.current = null;
      setSplitDone({
        shipments: before.filter((shipment) =>
          result.succeeded.includes(shipment.shipmentId)
        ),
        failedCount: result.failed.length,
      });

      setSelections((previous) => ({
        ...previous,
        partial: result.failed.map((failure) => failure.shipmentId),
      }));
    } catch (error) {
      const { status } = parseServerError(error);

      if (status !== null && status < 500) {
        splitCommand.current = null;
      }

      toast.error(getServerDenyMessage(error, '상자를 나누지 못했습니다.'));
    } finally {
      splitRunning.current = false;
      setSplitting(false);
    }
  };

  return (
    <div className="grid grid-cols-[minmax(0,1fr)] gap-3.5 px-4 text-sm">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
        <span>홈 / 주문관리 / STEP 3. 송장생성 단계 /</span>
        <b>송장 출력</b>
      </div>
      <h1 className="text-lg font-semibold">3-1 송장 출력</h1>
      <form
        className="border-t-2 border-primary"
        onSubmit={(event) => {
          event.preventDefault();

          if (!problem && !busy) {
            runSearch(form);
          }
        }}
      >
        <div className="grid grid-cols-[140px_minmax(0,1fr)_140px_minmax(0,1fr)] max-md:grid-cols-[104px_minmax(0,1fr)]">
          <ConditionRow label="창고" htmlFor="preparation-warehouse">
            <Select
              value={warehouseId}
              onValueChange={onWarehouseChange}
              disabled={busy}
            >
              <SelectTrigger
                id="preparation-warehouse"
                className={`w-[220px] ${FIELD}`}
                aria-label="창고"
              >
                <SelectValue placeholder="창고 선택" />
              </SelectTrigger>
              <SelectContent>
                {warehouses.map((warehouse) => (
                  <SelectItem
                    key={warehouse.id}
                    value={warehouse.id}
                    className="max-md:min-h-10"
                  >
                    {warehouse.name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ConditionRow>
          <ConditionRow label="피킹 방식" htmlFor="preparation-picking">
            <Select
              value={pickingMethod}
              onValueChange={(value) => {
                const method = methods.find((method) => method === value);

                if (method) {
                  setPickingMethod(method);
                }
              }}
              disabled={busy || !warehouseId}
            >
              <SelectTrigger
                id="preparation-picking"
                className={`w-[240px] ${FIELD}`}
                aria-label="피킹 방식"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {methods.map((method) => (
                  <SelectItem
                    key={method}
                    value={method}
                    className="max-md:min-h-10"
                  >
                    {PICKING_METHOD_LABELS[method]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ConditionRow>
          <ConditionRow
            label="받는 분·주문번호"
            htmlFor="preparation-keyword"
            wide
          >
            <Input
              id="preparation-keyword"
              className={`w-[280px] ${FIELD}`}
              value={form.keyword}
              maxLength={100}
              autoComplete="off"
              placeholder="이름 또는 주문번호"
              disabled={busy}
              onChange={(event) =>
                setForm({ ...form, keyword: event.target.value })
              }
            />
          </ConditionRow>
          <ConditionRow label="주문일자" wide>
            <div
              role="radiogroup"
              aria-label="주문일자"
              className="flex flex-wrap items-center gap-x-3.5 gap-y-1.5"
            >
              {PREPARATION_PERIODS.map((period) => (
                <label
                  key={period.key}
                  className="flex cursor-pointer items-center gap-1 max-md:min-h-10"
                >
                  <input
                    type="radio"
                    name="preparation-period"
                    className="accent-primary"
                    checked={form.period === period.key}
                    disabled={busy}
                    onChange={() => setForm(withPeriod(form, period.key))}
                  />
                  {period.label}
                </label>
              ))}
            </div>
            <div className="flex items-center gap-1">
              <Input
                type="date"
                aria-label="주문일자 시작"
                className={`w-[150px] ${FIELD}`}
                value={form.orderedFrom}
                disabled={busy}
                onChange={(event) =>
                  setForm({
                    ...form,
                    period: 'custom',
                    orderedFrom: event.target.value,
                  })
                }
              />
              <span className="text-muted-foreground">~</span>
              <Input
                type="date"
                aria-label="주문일자 끝"
                className={`w-[150px] ${FIELD}`}
                value={form.orderedTo}
                disabled={busy}
                onChange={(event) =>
                  setForm({
                    ...form,
                    period: 'custom',
                    orderedTo: event.target.value,
                  })
                }
              />
            </div>
          </ConditionRow>
          <ConditionRow
            label="판매처"
            htmlFor="preparation-channel"
            wide={!showHolders}
          >
            <Select
              value={form.channel || ALL}
              onValueChange={(value) =>
                setForm({ ...form, channel: value === ALL ? '' : value })
              }
              disabled={busy}
            >
              <SelectTrigger
                id="preparation-channel"
                className={`w-[220px] ${FIELD}`}
                aria-label="판매처"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ALL} className="max-md:min-h-10">
                  전체
                </SelectItem>
                {PREPARATION_CHANNELS.map((channel) => (
                  <SelectItem
                    key={channel.value}
                    value={channel.value}
                    className="max-md:min-h-10"
                  >
                    {channel.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </ConditionRow>
          {showHolders && (
            <ConditionRow label="화주" htmlFor="preparation-holder">
              <Select
                value={form.holder || ALL}
                onValueChange={(value) =>
                  setForm({ ...form, holder: value === ALL ? '' : value })
                }
                disabled={busy}
              >
                <SelectTrigger
                  id="preparation-holder"
                  className={`w-[220px] ${FIELD}`}
                  aria-label="화주"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL} className="max-md:min-h-10">
                    전체
                  </SelectItem>
                  {holderOptions.map((holder) => (
                    <SelectItem
                      key={holder.key}
                      value={holder.key}
                      className="max-md:min-h-10"
                    >
                      {holder.name} {holder.count}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </ConditionRow>
          )}
          {pickingMethod === 'multi_order' && (
            <ConditionRow label="카트 용량" htmlFor="preparation-capacity" wide>
              <Input
                id="preparation-capacity"
                className={`w-[160px] ${FIELD}`}
                type="number"
                min={1}
                step={1}
                value={cartCapacity}
                disabled={busy}
                onChange={(event) => setCartCapacity(event.target.value)}
              />
            </ConditionRow>
          )}
        </div>
        <div className="flex flex-col items-center gap-1.5 border-b border-[#dfe2e7] py-2.5">
          <button
            type="submit"
            disabled={busy || problem !== null}
            className="h-9 rounded-[3px] border border-[#245b88] bg-[#2f6ea5] px-12 text-sm font-bold text-white hover:bg-[#245b88] disabled:opacity-50 max-md:h-10"
          >
            검색
          </button>
          {problem && (
            <p role="alert" className="text-sm font-semibold">
              {problem}
            </p>
          )}
        </div>
      </form>
      {warehouseId && !methods.includes(pickingMethod) && (
        <p className="text-sm font-semibold text-foreground">
          이 창고에서 지원하는 피킹 방식을 선택하십시오.
        </p>
      )}
      {!warehouseId && (
        <p className="text-sm text-muted-foreground">창고를 선택하십시오.</p>
      )}
      {canRead && warehouseId && summary.isLoading && (
        <p role="status" className="text-sm text-muted-foreground">
          송장 출력 내역을 불러오는 중입니다.
        </p>
      )}
      {!canRead ? (
        shipmentRead.status === 'ready' && (
          <p className="text-sm text-muted-foreground">
            상자 목록은 {permissionLabel('fulfillment.shipment.read')} 권한이
            있어야 볼 수 있습니다.
          </p>
        )
      ) : summary.isError ? (
        <div role="alert" className="space-y-2">
          <p className="text-sm">송장 출력 내역을 불러오지 못했습니다.</p>
          <Button
            variant="outline"
            className="max-md:h-10"
            onClick={() => void summary.refetch()}
          >
            다시 불러오기
          </Button>
        </div>
      ) : (
        summary.data && (
          <>
            {targetNotice ? (
              <p
                role="status"
                className="text-sm font-semibold text-foreground"
              >
                {targetNotice}
              </p>
            ) : null}
            <DirectDeliveryAwaitingLine warehouseId={warehouseId} />
            <Tabs
              value={kind}
              onValueChange={(value) => {
                const tab = PREPARATION_TABS.find(
                  (entry) => entry.kind === value
                );

                if (!tab) {
                  return;
                }

                setKind(tab.kind);
                setActiveBucket(null);
                setSelections({});
              }}
              className="gap-3.5"
            >
              <div className="flex flex-wrap items-end border-b border-[#c9ced6]">
                <TabsList
                  aria-label="송장 출력 대상"
                  className="h-auto rounded-none bg-transparent p-0"
                >
                  {PREPARATION_TABS.map((tab) => (
                    <TabsTrigger
                      key={tab.kind}
                      value={tab.kind}
                      disabled={busy}
                      className="-mb-px h-10 flex-none rounded-none border border-transparent px-6 font-normal text-[#3f3f46] shadow-none data-[state=active]:border-primary data-[state=active]:border-b-white data-[state=active]:font-semibold data-[state=active]:text-primary data-[state=active]:shadow-none max-md:px-4"
                    >
                      {tab.label}
                      {tab.kind === 'apart' &&
                        (summary.data.kindCounts?.apart ?? 0) > 0 && (
                          <b className="text-[#dc2626]">
                            {summary.data.kindCounts?.apart}
                          </b>
                        )}
                    </TabsTrigger>
                  ))}
                </TabsList>
                <Link
                  href="/order/outbound-batches"
                  className="-mb-px inline-flex h-10 items-center border border-transparent px-6 text-sm text-[#3f3f46] hover:text-primary max-md:px-4"
                >
                  차수별 송장내역
                </Link>
              </div>
              <TabsContent value={kind} className="space-y-3.5">
                {search.keyword && (
                  <SearchResultLine
                    summary={summary.data}
                    keyword={search.keyword}
                    kind={kind}
                  />
                )}
                {(summary.data.beforeRangeCount ?? 0) > 0 && (
                  <p
                    role="status"
                    className="flex flex-wrap items-center gap-2 border border-[#c9ced6] bg-[#f5f6f8] px-3 py-2 font-semibold"
                  >
                    {beforeRangeText(applied)} 인쇄대기 상자가{' '}
                    {summary.data.beforeRangeCount}장 있어요.
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs max-md:h-10"
                      disabled={busy}
                      onClick={() => runSearch(withoutStart(applied))}
                    >
                      보기
                    </Button>
                  </p>
                )}
                <div className="flex flex-wrap items-center gap-2">
                  <p className="font-semibold">
                    <span className="text-[#dc2626]">한진택배</span>{' '}
                    {kind === 'apart' ? '별도인쇄건 송장 출력' : '송장 출력'}
                    {kind === 'apart' && (
                      <span className="ml-2 text-sm font-normal text-muted-foreground">
                        추가 발송과 교환으로 생긴 상자예요.
                      </span>
                    )}
                  </p>
                  {summary.data.channelCounts && (
                    <Button
                      type="button"
                      size="sm"
                      variant="outline"
                      className="h-7 px-2.5 text-xs max-md:h-10"
                      aria-expanded={showChannels}
                      onClick={() => setShowChannels(!showChannels)}
                    >
                      판매처별 자세히 보기
                    </Button>
                  )}
                </div>
                {showChannels && summary.data.channelCounts && (
                  <ChannelCountsTable counts={summary.data.channelCounts} />
                )}
                <BucketTable
                  key={JSON.stringify(search)}
                  kind={kind}
                  summary={summary.data}
                  busy={busy}
                  canPrepare={canPrepare}
                  selectedCount={(key) => selectedIds(key).length}
                  onView={(key) => {
                    setTargetNotice(null);
                    setActiveBucket(key);
                  }}
                  onPrepare={prepare}
                  onSplit={() => setConfirmingSplit(selectedIds('partial'))}
                  search={search}
                />
                {activeBucket === 'all' && (
                  <AllBoxesList
                    summary={summary.data}
                    historyHref={historyHrefOf(
                      'all',
                      printBuckets.reduce(
                        (total, entry) => total + entry.count,
                        0
                      ),
                      printBuckets.flatMap((entry) => entry.shipments)
                    )}
                  />
                )}
                {bucket && (
                  <BucketList
                    bucket={bucket}
                    warehouseId={warehouseId}
                    selectedIds={selectedIds(bucket.bucket)}
                    busy={busy}
                    onToggle={toggle}
                    onToggleAll={toggleAll}
                    onMerge={setSheetShipmentId}
                    canPrepare={canPrepare}
                    onPrepareSeparately={() => prepare('mergeable')}
                    historyHref={historyHrefOf(
                      bucket.bucket,
                      bucket.count,
                      bucket.shipments,
                      // 처음 체크된 묶음은 사람이 고른 게 아니라 줄 전체로 본다
                      selections[bucket.bucket] === undefined
                        ? undefined
                        : chosenSubset(selectedIds(bucket.bucket), bucket.count)
                    )}
                  />
                )}
                {summary.data.dateCounts && (
                  <DateCountsTable
                    counts={summary.data.dateCounts}
                    disabled={busy}
                    onPick={(date) => runSearch(onlyDay(applied, date))}
                  />
                )}
              </TabsContent>
            </Tabs>
          </>
        )
      )}
      {confirmingSplit && (
        <SplitConfirmDialog
          shipments={shipmentsOf('partial', confirmingSplit)}
          onClose={() => setConfirmingSplit(null)}
          onConfirm={(ids) => void splitShipments(ids)}
        />
      )}
      {splitDone && (
        <SplitResultDialog
          shipments={splitDone.shipments}
          failedCount={splitDone.failedCount}
          canPrepare={canPrepare}
          onPrepare={prepareSplit}
          onShowWaiting={() => {
            setSplitDone(null);
            setActiveBucket('unavailable');
          }}
          onClose={() => setSplitDone(null)}
        />
      )}
      {preparation && (
        <PrepareDialog {...preparation} onClose={() => setPreparation(null)} />
      )}
      {sheetShipmentId && (
        <ConsolidationSheet
          shipmentId={sheetShipmentId}
          open
          onOpenChange={(open) => {
            if (!open) {
              setSheetShipmentId('');
            }
          }}
          onPrepare={(shipmentId) => {
            setSheetShipmentId('');
            setTarget(shipmentId);
          }}
        />
      )}
    </div>
  );
}
