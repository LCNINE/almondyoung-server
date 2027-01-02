import { Select } from '../core/design/Select';
import { useEffect, useState, type KeyboardEvent } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useHoldScreen } from '../core/operations/workArea';
import { useWarehouse } from '../app/warehouse-context';
import { localStoragePrefs, type DevicePrefs } from '../core/data/devicePrefs';
import { errorMessage } from '../core/data/errorMessage';
import {
  deleteReason,
  StockError,
  stockErrorText,
  useDeleteSku,
  useDeleteSkuGroup,
  useLoadGroupMembers,
  useStockGroups,
  useStockSuppliers,
  useUpdateSku,
} from './api';
import { AdjustDialog } from './AdjustDialog';
import {
  pickedGroups,
  pickedTargets,
  runEach,
  targetName,
  type BatchResult,
  type Outcome,
} from './batch';
import { BatchResultDialog } from './BatchResultDialog';
import { IoDialog } from './IoDialog';
import { MoveDialog, type MoveTarget } from './MoveDialog';
import { OptionHistoryDialog } from './OptionHistoryDialog';
import { SkuEditDialog } from './SkuEditDialog';
import { LabelSettingWindow, PrintDialog } from './PrintDialog';
import { AddToQueueDialog } from './AddToQueueDialog';
import { LabelQueueWindow } from './LabelQueueWindow';
import { useLabelQueue } from './labelQueue';
import { useReceipts } from './putaway';
import type { PrintRaw } from '../core/hardware/print/labelPrinter';
import { Pager } from '../core/design/Pager';
import { RestockDialog } from './RestockDialog';
import { PutawayView } from './PutawayView';
import { StockLayout } from './StockLayout';
import { Chevron, Menu, type MenuItem } from './StockMenus';
import { StockRows, StockRowsSkeleton } from './StockRows';
import { FormRow, StockWindow } from './StockWindow';
import type {
  StockExtFilters,
  StockFilter,
  StockGroup,
  StockOptionSort,
  StockSearchBy,
  StockSku,
  StockSort,
  StockType,
} from './types';

const LIMIT = 20;
const SAVED_KEY = 'stock.savedSearches';
const HOWS: Array<{ value: StockSearchBy; name: string }> = [
  { value: 'all', name: '통합검색' },
  { value: 'name', name: '상품명' },
  { value: 'barcode', name: '바코드번호' },
  { value: 'location', name: '위치(포함)' },
  { value: 'supplier', name: '공급처' },
];

const FILTERS: Array<{ name: string; queue: StockFilter }> = [
  { name: '재고있는상품만표시', queue: 'in_stock' },
  { name: '재고없는상품만표시', queue: 'out_of_stock' },
  { name: '안정재고있는상품만표시', queue: 'has_safety_stock' },
  { name: '안정재고미만만표시', queue: 'below_safety_stock' },
  { name: '마이너스재고상품만표시', queue: 'negative' },
  { name: '미발송있는상품만표시', queue: 'unshipped' },
  { name: '미발송없는상품만표시', queue: 'no_unshipped' },
];

interface Terms {
  search: string;
  searchBy: StockSearchBy;
  search2: string;
  searchBy2: StockSearchBy;
  optionSearch: string;
  optionSearch2: string;
  ext: StockExtFilters;
}

const NO_TERMS: Terms = {
  search: '',
  searchBy: 'all',
  search2: '',
  searchBy2: 'all',
  optionSearch: '',
  optionSearch2: '',
  ext: {},
};

type SaleStatus = NonNullable<StockExtFilters['saleStatus']>;
type SoldOut = NonNullable<StockExtFilters['soldOut']>;

const SALE_STATUSES: Array<{ value: SaleStatus | ''; name: string }> = [
  { value: '', name: '판매상태' },
  { value: 'on_sale', name: '판매중' },
  { value: 'not_on_sale', name: '미판매' },
];

const SOLD_OUTS: Array<{ value: SoldOut | ''; name: string }> = [
  { value: '', name: '전체품절여부' },
  { value: 'none', name: '미품절' },
  { value: 'partial', name: '일부품절' },
  { value: 'all', name: '전체품절' },
];

const PRODUCT_ACTIONS = ['입고예정일 설정', '상품위치변경', '상품 삭제'];
const OPTION_ACTIONS = [
  '옵션위치수정',
  '재고연동사용',
  '재고연동미사용',
  '옵션삭제',
];
const updown = <K extends string>(pairs: Array<[string, K]>) =>
  pairs.flatMap(
    ([name, key]): Array<{ value: `${K}_asc` | `${K}_desc`; name: string }> => [
      { value: `${key}_asc`, name: `${name}(오름)` },
      { value: `${key}_desc`, name: `${name}(내림)` },
    ]
  );

const SORTS: Array<{ value: StockSort | ''; name: string }> = [
  { value: '', name: '상품정렬' },
  ...updown([
    ['상품명', 'name'],
    ['등록일', 'registered'],
  ]),
  { value: 'supplier_asc', name: '공급처(오름)' },
  ...updown([
    ['상품코드', 'code'],
    ['옵션현재재고', 'option_stock'],
    ['상품현재재고', 'product_stock'],
    ['미발송수량순', 'unshipped'],
  ]),
];

const OPTION_SORTS: Array<{ value: StockOptionSort | ''; name: string }> = [
  { value: '', name: '상품내 옵션정렬' },
  ...updown([
    ['옵션명', 'name'],
    ['옵션등록일', 'registered'],
    ['현재재고', 'stock'],
    ['바코드번호', 'barcode'],
  ]),
];

interface Saved {
  name: string;
  how: string;
  q: string;
  filters: StockFilter[];
  how2?: string;
  q2?: string;
  opt?: string;
  opt2?: string;
  ext?: StockExtFilters;
  sort?: StockSort;
  optionSort?: StockOptionSort;
}

const toSearchBy = (how: string | undefined): StockSearchBy =>
  HOWS.find((h) => h.value === how || h.name === how)?.value ?? 'all';

const savedTerms = (s: Saved): Terms => ({
  search: s.q ?? '',
  searchBy: toSearchBy(s.how),
  search2: s.q2 ?? '',
  searchBy2: toSearchBy(s.how2),
  optionSearch: s.opt ?? '',
  optionSearch2: s.opt2 ?? '',
  ext: s.ext ?? {},
});

function readSaved(prefs: DevicePrefs): Saved[] {
  try {
    const list: unknown = JSON.parse(prefs.get(SAVED_KEY) ?? '[]');

    return Array.isArray(list) ? (list as Saved[]) : [];
  } catch {
    return [];
  }
}

interface ProductPlan {
  group: StockGroup;
  skus: Array<Pick<StockSku, 'skuId' | 'skuName'>>;
}

export type StockDialog =
  | { kind: 'adjust'; group: StockGroup }
  | { kind: 'history'; group: StockGroup; sku: StockSku }
  | { kind: 'edit'; skuId: string; groupName: string }
  | { kind: 'print' }
  | { kind: 'queue-add' }
  | { kind: 'queue' }
  | { kind: 'restock' }
  | { kind: 'move'; title: string; targets: MoveTarget[] }
  | { kind: 'label-setting' }
  | { kind: 'batch'; title: string; doneText: string; result: BatchResult }
  | { kind: 'confirm'; title: string; text: string; run(): void };

export function StockListPage({
  prefs = localStoragePrefs,
  initialIo,
  print,
}: {
  prefs?: DevicePrefs;
  initialIo?: 'in' | 'out';
  print?: PrintRaw;
}) {
  const navigate = useNavigate();
  const { warehouseId } = useWarehouse();
  const [form, setForm] = useState<Terms>(NO_TERMS);
  const [more, setMore] = useState(false);
  const [terms, setTerms] = useState<Terms>(NO_TERMS);
  const [filters, setFilters] = useState<StockFilter[]>([]);
  const [page, setPage] = useState(1);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [menu, setMenu] = useState('');
  const [tip, setTip] = useState('');
  const [ext, setExt] = useState(false);
  const [sort, setSort] = useState<StockSort | ''>('');
  const [optionSort, setOptionSort] = useState<StockOptionSort | ''>('');
  const [totals, setTotals] = useState(false);
  const [saved, setSaved] = useState<Saved[]>(() => readSaved(prefs));
  const [saving, setSaving] = useState<{
    name: string;
    error: string;
    confirm?: boolean;
  } | null>(null);
  const [dialog, setDialog] = useState<StockDialog | null>(null);
  const queue = useLabelQueue('created');
  const [queueReceipts, noteReceipt] = useReceipts();
  const [msg, setMsg] = useState('');
  const [batching, setBatching] = useState(false);
  const [io, setIo] = useState<{
    mode: 'in' | 'out';
    group?: StockGroup;
  } | null>(() => (initialIo ? { mode: initialIo } : null));

  const [putaway, setPutaway] = useState<{
    warehouseId: string;
    skuId?: string;
  } | null>(null);
  const openPutaway = (at: string, skuId?: string) =>
    setPutaway({ warehouseId: at, skuId });

  useHoldScreen(io !== null || dialog !== null || putaway !== null);

  const qc = useQueryClient();
  const updateSku = useUpdateSku();
  const deleteSku = useDeleteSku();
  const deleteSkuGroup = useDeleteSkuGroup();
  const loadGroupMembers = useLoadGroupMembers();
  const suppliers = useStockSuppliers();
  const groups = useStockGroups(
    warehouseId
      ? {
          warehouseId,
          ...terms,
          queue: filters,
          sort: sort || undefined,
          optionSort: optionSort || undefined,
          page,
          limit: LIMIT,
        }
      : null
  );
  const data = groups.data;
  const last = Math.max(1, Math.ceil((data?.total ?? 0) / LIMIT));
  const settled = data && !groups.isPlaceholderData;

  useEffect(() => {
    if (settled && page > last) setPage(last);
  }, [settled, page, last]);

  const supplierList = suppliers.data ?? [];
  const freshSuppliers = suppliers.isSuccess && !suppliers.isFetching;
  const listed = (id: string | undefined) =>
    !id || supplierList.some((x) => x.id === id);
  const known = (id: string | undefined) => !freshSuppliers || listed(id);
  const formKnown = known(form.ext.supplierId);
  const termsKnown = known(terms.ext.supplierId);

  useEffect(() => {
    const drop = (now: Terms) => ({
      ...now,
      ext: { ...now.ext, supplierId: undefined },
    });

    if (!formKnown) setForm(drop);

    if (!termsKnown) {
      setTerms(drop);
      setPage(1);
    }
  }, [formKnown, termsKnown]);

  const run = (next: {
    terms?: Terms;
    filters?: StockFilter[];
    sort?: StockSort | '';
    optionSort?: StockOptionSort | '';
    page?: number;
  }) => {
    if (next.terms) setTerms(next.terms);
    if (next.filters) setFilters(next.filters);
    if (next.sort !== undefined) setSort(next.sort);
    if (next.optionSort !== undefined) setOptionSort(next.optionSort);
    setPage(next.page ?? 1);
    setPicked(new Set());
    setTip('');
  };

  const field =
    <K extends keyof Terms>(key: K) =>
    (value: Terms[K]) =>
      setForm((now) => ({ ...now, [key]: value }));

  const extField =
    <K extends keyof StockExtFilters>(key: K) =>
    (value: StockExtFilters[K] | '') =>
      setForm((now) => ({
        ...now,
        ext: { ...now.ext, [key]: value || undefined },
      }));

  const toggleMore = () => {
    if (!more) return setMore(true);

    setMore(false);
    setForm({ ...form, search2: '', searchBy2: 'all' });

    if (terms.search2)
      run({ terms: { ...terms, search2: '', searchBy2: 'all' } });
  };

  const onPick = (ids: string[], on: boolean) =>
    setPicked((now) => {
      const next = new Set(now);
      ids.forEach((id) => (on ? next.add(id) : next.delete(id)));

      return next;
    });

  const enter = (go: () => void) => (e: KeyboardEvent) => {
    if (e.key !== 'Enter' || e.nativeEvent.isComposing) return;

    e.preventDefault();
    go();
  };

  const closeMenuKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !menu) return;

    e.stopPropagation();
    e.nativeEvent.stopImmediatePropagation();
    setMenu('');
  };

  const toggle = (name: string) => () => {
    setMenu(menu === name ? '' : name);
    setTip('');
  };
  const pickedHead = picked.size
    ? `옵션 ${picked.size}개 선택됨`
    : '선택한 항목이 없어요';
  const menuProps = (name: string) => ({
    open: menu === name,
    onToggle: toggle(name),
    onPick: () => setMenu(''),
  });

  const targets = pickedTargets(data?.data ?? [], picked);

  const runBatch = async (
    title: string,
    work: (removed: Set<string>) => Promise<BatchResult>,
    doneText: (result: BatchResult) => string
  ) => {
    setBatching(true);

    try {
      const removed = new Set<string>();
      const result = await work(removed);

      if (removed.size) {
        setPicked((now) => new Set([...now].filter((id) => !removed.has(id))));
      }

      await qc.invalidateQueries({ queryKey: ['stock-groups'] });
      setDialog({ kind: 'batch', title, doneText: doneText(result), result });
    } finally {
      setBatching(false);
    }
  };

  const setStockLink = (title: string, stockType: StockType) => () =>
    runBatch(
      title,
      () =>
        runEach(targets, targetName, async ({ sku }) => {
          if (
            sku.stockType === 'drop_shipped' ||
            sku.stockType === 'consignment'
          ) {
            return { skip: '직배송·위탁 옵션은 바꾸지 않았어요' };
          }

          await updateSku.mutateAsync({
            skuId: sku.skuId,
            body: { stockType },
          });

          return 'done';
        }),
      (result) => `${result.done}개 바꿨어요`
    );

  const removeSku = async (
    skuId: string,
    removed: Set<string>
  ): Promise<Outcome> => {
    try {
      await deleteSku.mutateAsync(skuId);
    } catch (err) {
      throw new StockError(deleteReason(err));
    }

    removed.add(skuId);

    return 'done';
  };

  const deletedText = (result: BatchResult) => `${result.done}개 지웠어요`;

  const deleteOptions = () =>
    setDialog({
      kind: 'confirm',
      title: '옵션삭제',
      text: `옵션 ${targets.length}개를 지울까요?`,
      run: () =>
        runBatch(
          '옵션삭제',
          (removed) =>
            runEach(targets, targetName, ({ sku }) =>
              removeSku(sku.skuId, removed)
            ),
          deletedText
        ),
    });

  const removeProducts = async (plan: ProductPlan[], removed: Set<string>) => {
    const total: BatchResult = { done: 0, failed: [], skipped: [] };

    for (const { group, skus } of plan) {
      const result = await runEach(
        skus.map((sku) => ({ group, sku })),
        targetName,
        ({ sku }) => removeSku(sku.skuId, removed)
      );

      total.done += result.done;
      total.failed.push(...result.failed);
      total.skipped.push(...result.skipped);

      if (result.failed.length || !group.groupId) {
        continue;
      }

      try {
        await deleteSkuGroup.mutateAsync(group.groupId);
      } catch (err) {
        total.failed.push({ name: group.groupName, reason: deleteReason(err) });
      }
    }

    return total;
  };

  const planProducts = (chosen: StockGroup[]) =>
    Promise.all(
      chosen.map(async (group): Promise<ProductPlan> => {
        if (!group.groupId) {
          return { group, skus: group.skus };
        }

        const members = await loadGroupMembers(group.groupId);

        return {
          group,
          skus: members.map((m) => ({ skuId: m.id, skuName: m.name })),
        };
      })
    );

  const deleteProducts = async () => {
    setBatching(true);

    try {
      const plan = await planProducts(pickedGroups(data?.data ?? [], picked));
      const options = plan.reduce((n, item) => n + item.skus.length, 0);

      setDialog({
        kind: 'confirm',
        title: '상품 삭제',
        text: `상품 ${plan.length}개(옵션 ${options}개)를 지울까요?`,
        run: () =>
          runBatch(
            '상품 삭제',
            (removed) => removeProducts(plan, removed),
            deletedText
          ),
      });
    } catch (err) {
      setTip(stockErrorText(err));
    } finally {
      setBatching(false);
    }
  };

  const moveProducts = async () => {
    setBatching(true);

    try {
      const plan = await planProducts(pickedGroups(data?.data ?? [], picked));

      setDialog({
        kind: 'move',
        title: '상품위치변경',
        targets: plan.flatMap(({ group, skus }) =>
          skus.map((sku) => ({ group, sku }))
        ),
      });
    } catch (err) {
      setTip(stockErrorText(err));
    } finally {
      setBatching(false);
    }
  };

  const productRuns: Record<string, () => void> = {
    '입고예정일 설정': () => setDialog({ kind: 'restock' }),
    상품위치변경: moveProducts,
    '상품 삭제': deleteProducts,
  };
  const writable = targets.length > 0 && !batching && !groups.isError;
  const productItems: MenuItem[] = PRODUCT_ACTIONS.map((name) => ({
    name,
    run: writable ? productRuns[name] : undefined,
  }));

  const optionRuns: Record<string, () => void> = {
    옵션위치수정: () =>
      setDialog({ kind: 'move', title: '옵션위치수정', targets }),
    재고연동사용: setStockLink('재고연동사용', 'physical'),
    재고연동미사용: setStockLink('재고연동미사용', 'infinite'),
    옵션삭제: deleteOptions,
  };
  const optionItems: MenuItem[] = OPTION_ACTIONS.map((name) => ({
    name,
    run: writable ? optionRuns[name] : undefined,
  }));

  const printItems: MenuItem[] = [
    {
      name: '선택항목옵션 바코드인쇄',
      run: () =>
        picked.size
          ? setDialog({ kind: 'print' })
          : setTip('먼저 인쇄할 상품을 선택해 주세요'),
    },
    {
      name: '인쇄대기에 추가',
      run: () =>
        picked.size
          ? setDialog({ kind: 'queue-add' })
          : setTip('먼저 인쇄할 상품을 선택해 주세요'),
    },
    {
      name: queue.isError
        ? '인쇄대기 목록 (못 불러옴)'
        : queue.data
          ? `인쇄대기 목록 ${queue.data.length}`
          : '인쇄대기 목록',
      run: () => setDialog({ kind: 'queue' }),
    },
    {
      name: '바코드인쇄 환경설정',
      run: () => setDialog({ kind: 'label-setting' }),
    },
  ];

  const storeSaved = (next: Saved[], text: string) => {
    prefs.set(SAVED_KEY, JSON.stringify(next));
    setSaved(next);
    setTip(text);
  };

  const saveSearch = (overwrite = false) => {
    const name = saving?.name.trim();

    if (!name) return setSaving({ name: '', error: '조건 이름을 넣어 주세요' });

    const exists = saved.some((s) => s.name === name);

    if (exists && !overwrite)
      return setSaving({ name, error: '', confirm: true });

    const entry: Saved = {
      name,
      how: form.searchBy,
      q: form.search,
      filters,
      how2: form.searchBy2,
      q2: form.search2,
      opt: form.optionSearch,
      opt2: form.optionSearch2,
      ext: form.ext,
      sort: sort || undefined,
      optionSort: optionSort || undefined,
    };

    storeSaved(
      exists
        ? saved.map((s) => (s.name === name ? entry : s))
        : [...saved, entry],
      '검색조건을 저장했어요'
    );
    setSaving(null);
  };

  const removeSaved = (name: string) =>
    storeSaved(
      saved.filter((s) => s.name !== name),
      `'${name}' 조건을 지웠어요`
    );

  const actions = {
    adjust: (group: StockGroup) => setDialog({ kind: 'adjust', group }),
    io: (group: StockGroup, mode: 'in' | 'out') => setIo({ mode, group }),
    history: (group: StockGroup, sku: StockSku) =>
      setDialog({ kind: 'history', group, sku }),
    edit: (group: StockGroup, sku: StockSku) =>
      setDialog({
        kind: 'edit',
        skuId: sku.skuId,
        groupName: group.groupName,
      }),
  };

  return (
    <StockLayout
      page="list"
      io={io?.mode}
      locked={batching}
      onWarehouse={() => {
        setPicked(new Set());
        setPage(1);
      }}
      onOpenIo={(mode) => setIo({ mode })}
      overlay={
        putaway ? (
          <PutawayView
            warehouseId={putaway.warehouseId}
            skuId={putaway.skuId}
            back={{
              label:
                dialog?.kind === 'queue' ? '인쇄대기 목록으로' : '상품 입고로',
              run: () => setPutaway(null),
            }}
            onReceipt={noteReceipt}
          />
        ) : dialog?.kind === 'edit' ? (
          <SkuEditDialog
            key={dialog.skuId}
            skuId={dialog.skuId}
            groupName={dialog.groupName}
            onReceipt={noteReceipt}
            onClose={() => setDialog(null)}
            onDone={(text) => {
              setDialog(null);
              setMsg(text);
            }}
          />
        ) : null
      }
      onEscape={() => {
        if (!menu) return false;

        setMenu('');

        return true;
      }}
    >
      <div className="shead" onKeyDown={closeMenuKey}>
        <h2>
          <i aria-hidden="true" />
          검색
        </h2>
        <div className="row" style={{ gap: 6 }}>
          <div className="mwrap r">
            <button
              type="button"
              className={menu === '도움말' ? 'btn sm mbtn open' : 'btn sm mbtn'}
              aria-expanded={menu === '도움말'}
              onClick={toggle('도움말')}
            >
              도움말
            </button>
            {menu === '도움말' && (
              <div className="menu help">
                <b>통합검색</b>
                <div>
                  상품명·옵션명·상품코드에 검색어가 들어간 상품을 보여 줘요
                </div>
                <b>표기 방식</b>
                <div>여러 개를 누르면 모두 해당하는 상품만 보여 줘요</div>
                <b>목록 색</b>
                <div>
                  재고가 안정재고보다 적은 옵션은 연한 빨간색으로 보여요
                </div>
              </div>
            )}
          </div>
          <button
            type="button"
            className="btn sm mbtn"
            onClick={() => {
              setMenu('');
              setForm(NO_TERMS);
              setMore(false);
              run({ terms: NO_TERMS, filters: [] });
            }}
          >
            초기화
          </button>
          <button
            type="button"
            className="btn sm mbtn"
            onClick={() => setSaving({ name: '', error: '' })}
          >
            검색조건저장
          </button>
          <div className="mwrap r">
            <button
              type="button"
              className={
                menu === '저장된 조건' ? 'btn sm mbtn open' : 'btn sm mbtn'
              }
              aria-haspopup="menu"
              aria-expanded={menu === '저장된 조건'}
              onClick={toggle('저장된 조건')}
            >
              저장된 조건
              <Chevron />
            </button>
            {menu === '저장된 조건' && (
              <div className="menu" role="menu">
                {saved.length === 0 && (
                  <div className="mnone">저장된 조건이 없습니다</div>
                )}
                <div className="mgrid">
                  {saved.map((s) => (
                    <div key={s.name} className="mrow">
                      <button
                        type="button"
                        role="menuitem"
                        className="mi"
                        onClick={() => {
                          const next = savedTerms(s);

                          setMenu('');
                          setForm(next);
                          setMore(next.search2 !== '');

                          if (Object.values(next.ext).some(Boolean))
                            setExt(true);

                          run({
                            terms: next,
                            filters: s.filters,
                            sort: s.sort ?? '',
                            optionSort: s.optionSort ?? '',
                          });
                        }}
                      >
                        {s.name}
                      </button>
                      <button
                        type="button"
                        role="menuitem"
                        className="mx"
                        aria-label={`${s.name} 조건 지우기`}
                        title="조건 지우기"
                        onClick={() => removeSaved(s.name)}
                      >
                        <svg
                          aria-hidden="true"
                          width="12"
                          height="12"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth="2.6"
                          strokeLinecap="round"
                        >
                          <path d="M6 6l12 12M18 6 6 18" />
                        </svg>
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      <section className="card srch">
        <div className="frow">
          <div className="fl">통합검색</div>
          <div className="fstack">
            <div className="fc">
              <Select
                label="검색 기준"
                className="w-[140px]"
                value={form.searchBy}
                options={HOWS}
                onChange={field('searchBy')}
              />
              <input
                className="field grow"
                aria-label="검색어"
                data-f="search"
                value={form.search}
                onChange={(e) => field('search')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
              <button
                type="button"
                className="btn mbtn"
                aria-expanded={more}
                onClick={toggleMore}
              >
                + 키워드 검색 추가
              </button>
            </div>
            {more && (
              <div className="fc">
                <Select
                  label="두 번째 검색 기준"
                  className="w-[140px]"
                  value={form.searchBy2}
                  options={HOWS}
                  onChange={field('searchBy2')}
                />
                <input
                  className="field grow"
                  aria-label="두 번째 검색어"
                  value={form.search2}
                  onChange={(e) => field('search2')(e.target.value)}
                  onKeyDown={enter(() => run({ terms: form }))}
                />
              </div>
            )}
            <div className="fc">
              <span className="olbl">옵션 검색</span>
              <input
                className="field"
                style={{ width: 180 }}
                aria-label="옵션 검색"
                value={form.optionSearch}
                onChange={(e) => field('optionSearch')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
              <span className="olbl">AND</span>
              <input
                className="field"
                style={{ width: 180 }}
                aria-label="옵션 검색 추가"
                value={form.optionSearch2}
                onChange={(e) => field('optionSearch2')(e.target.value)}
                onKeyDown={enter(() => run({ terms: form }))}
              />
            </div>
          </div>
        </div>
        <button
          type="button"
          className={ext ? 'ext on' : 'ext'}
          aria-expanded={ext}
          onClick={() => setExt(!ext)}
        >
          확장필터
          <Chevron />
        </button>
        {ext && (
          <>
            <FormRow label="공급처">
              <Select
                label="전체공급처"
                value={form.ext.supplierId ?? ''}
                options={[
                  { value: '', name: '전체공급처' },
                  ...supplierList.map((x) => ({
                    value: x.id,
                    name: x.name,
                  })),
                  ...(form.ext.supplierId && !listed(form.ext.supplierId)
                    ? [{ value: form.ext.supplierId, name: '선택한 공급처' }]
                    : []),
                ]}
                onChange={extField('supplierId')}
              />
            </FormRow>
            <FormRow label="상품">
              <Select<SaleStatus | ''>
                label="판매상태"
                value={form.ext.saleStatus ?? ''}
                options={SALE_STATUSES}
                onChange={extField('saleStatus')}
              />
              <Select<SoldOut | ''>
                label="전체품절여부"
                value={form.ext.soldOut ?? ''}
                options={SOLD_OUTS}
                onChange={extField('soldOut')}
              />
            </FormRow>
            <FormRow label="상품등록일자">
              <DateRange
                label="상품등록일자"
                from={form.ext.registeredFrom ?? ''}
                to={form.ext.registeredTo ?? ''}
                onFrom={extField('registeredFrom')}
                onTo={extField('registeredTo')}
              />
            </FormRow>
            <FormRow label="입고예정일">
              <DateRange
                label="입고예정일"
                from={form.ext.restockFrom ?? ''}
                to={form.ext.restockTo ?? ''}
                onFrom={extField('restockFrom')}
                onTo={extField('restockTo')}
              />
            </FormRow>
          </>
        )}
      </section>
      <div
        style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}
      >
        <button
          type="button"
          className="btn lg dark"
          onClick={() => run({ terms: form })}
        >
          검색
        </button>
      </div>
      <section className="card flts">
        <div className="frow">
          <div className="fl">표기 방식</div>
          <div className="fc">
            {FILTERS.map((f) => {
              const on = filters.includes(f.queue);

              return (
                <button
                  key={f.name}
                  type="button"
                  className={on ? 'flt on' : 'flt'}
                  aria-pressed={on}
                  onClick={() =>
                    run({
                      filters: on
                        ? filters.filter((x) => x !== f.queue)
                        : [...filters, f.queue],
                    })
                  }
                >
                  {f.name}
                </button>
              );
            })}
          </div>
        </div>
      </section>
      {msg && (
        <div className="msg" role="status">
          <span className="dotg" />
          {msg}
          <button
            type="button"
            className="btn sm"
            onClick={() => void navigate({ to: '/stock/log' })}
          >
            입출고 목록 보기
          </button>
        </div>
      )}
      {menu && (
        <div
          className="mback"
          onClick={() => setMenu('')}
          onWheel={(e) =>
            e.currentTarget.closest('.main')?.scrollBy(e.deltaX, e.deltaY)
          }
        />
      )}
      <div className="tools" onKeyDown={closeMenuKey}>
        {totals ? (
          <>
            {data && data.summary.totalCostAmount !== null && (
              <span className="picked">
                {`재고금액합계(원가*수량) : ${data.summary.totalCostAmount.toLocaleString('ko-KR')}원`}
              </span>
            )}
            <span className="picked">
              {`재고수량합계 : ${(data?.summary.totalQuantity ?? 0).toLocaleString('ko-KR')}개`}
            </span>
          </>
        ) : (
          <button
            type="button"
            className="btn sm mbtn"
            onClick={() => setTotals(true)}
          >
            합계수량, 합계금액 보기
          </button>
        )}
        <Menu
          name="바코드 인쇄"
          items={printItems}
          head={pickedHead}
          {...menuProps('바코드 인쇄')}
        />
        <Menu
          name="선택된 상품 설정"
          count={picked.size}
          items={productItems}
          head={pickedHead}
          {...menuProps('선택된 상품 설정')}
        />
        <Menu
          name="선택된 옵션 설정"
          count={picked.size}
          items={optionItems}
          head={pickedHead}
          {...menuProps('선택된 옵션 설정')}
        />
        <span style={{ flex: 1 }} />
        <Select
          label="상품정렬"
          align="right"
          value={sort}
          options={SORTS}
          onChange={(next) => run({ sort: next })}
        />
        <Select
          label="상품내 옵션정렬"
          align="right"
          value={optionSort}
          options={OPTION_SORTS}
          onChange={(next) => run({ optionSort: next })}
        />
      </div>
      {tip && (
        <div className="tip" role="status">
          {tip}
        </div>
      )}
      {groups.isError && (
        <div className="errline" role="alert">
          {errorMessage(groups.error)}
        </div>
      )}
      {groups.isLoading && <StockRowsSkeleton />}
      {data && (
        <StockRows
          groups={data.data}
          picked={picked}
          onPick={onPick}
          actions={actions}
        />
      )}
      <div className="tools b" onKeyDown={closeMenuKey}>
        <Menu
          name="선택된 상품 설정"
          count={picked.size}
          items={productItems}
          head={pickedHead}
          {...menuProps('아래 상품')}
        />
        <Menu
          name="선택된 옵션 설정"
          count={picked.size}
          items={optionItems}
          head={pickedHead}
          {...menuProps('아래 옵션')}
        />
      </div>
      <Pager current={page} last={last} onPage={(p) => run({ page: p })} />
      {dialog?.kind === 'adjust' && (
        <AdjustDialog
          group={dialog.group}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setMsg(text);
          }}
        />
      )}
      {io && (
        <IoDialog
          mode={io.mode}
          group={io.group}
          onClose={() => setIo(null)}
          onHistory={(group, sku) => setDialog({ kind: 'history', group, sku })}
          onOpenQueue={() => setDialog({ kind: 'queue' })}
          onPutaway={openPutaway}
          covered={dialog?.kind === 'queue'}
          queueReceipts={io.mode === 'in' ? queueReceipts : undefined}
          prefs={prefs}
        />
      )}
      {dialog?.kind === 'print' && (
        <PrintDialog
          picked={(data?.data ?? []).flatMap((group) =>
            group.skus
              .filter((sku) => picked.has(sku.skuId))
              .map((sku) => ({ group, sku }))
          )}
          prefs={prefs}
          print={print}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setMsg(text);
          }}
        />
      )}
      {dialog?.kind === 'queue-add' && (
        <AddToQueueDialog
          rows={(data?.data ?? []).flatMap((group) =>
            group.skus
              .filter((sku) => picked.has(sku.skuId))
              .map((sku) => ({ group, sku }))
          )}
          onClose={() => setDialog(null)}
          onDone={(text) => {
            setDialog(null);
            setMsg(text);
          }}
        />
      )}
      {dialog?.kind === 'queue' && (
        <LabelQueueWindow
          warehouseId={warehouseId}
          prefs={prefs}
          print={print}
          onReceipt={noteReceipt}
          queueReceipts={queueReceipts}
          onPutaway={openPutaway}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'restock' && (
        <RestockDialog
          targets={targets}
          onClose={() => setDialog(null)}
          onDone={(result) => {
            setDialog(null);
            void runBatch(
              '입고예정일 설정',
              async () => result,
              (r) => `${r.done}개 저장했어요`
            );
          }}
        />
      )}
      {dialog?.kind === 'move' && warehouseId && (
        <MoveDialog
          title={dialog.title}
          targets={dialog.targets}
          warehouseId={warehouseId}
          onClose={() => setDialog(null)}
          onDone={(result) => {
            const title = dialog.title;

            setDialog(null);
            void runBatch(
              title,
              async () => result,
              (r) => `${r.done}개 옮겼어요`
            );
          }}
        />
      )}
      {dialog?.kind === 'batch' && (
        <BatchResultDialog
          title={dialog.title}
          doneText={dialog.doneText}
          result={dialog.result}
          onClose={() => setDialog(null)}
        />
      )}
      {dialog?.kind === 'confirm' && (
        <StockWindow
          title={dialog.title}
          size="w1"
          onClose={() => setDialog(null)}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                onClick={() => {
                  setDialog(null);
                  dialog.run();
                }}
              >
                지우기
              </button>
              <button
                type="button"
                className="btn"
                autoFocus
                onClick={() => setDialog(null)}
              >
                취소
              </button>
            </>
          }
        >
          <div className="wtext">{dialog.text}</div>
        </StockWindow>
      )}
      {dialog?.kind === 'label-setting' && (
        <LabelSettingWindow prefs={prefs} onClose={() => setDialog(null)} />
      )}
      {dialog?.kind === 'history' && (
        <OptionHistoryDialog
          group={dialog.group}
          sku={dialog.sku}
          onClose={() => setDialog(null)}
          onEdit={() =>
            setDialog({
              kind: 'edit',
              skuId: dialog.sku.skuId,
              groupName: dialog.group.groupName,
            })
          }
        />
      )}
      {saving?.confirm && (
        <StockWindow
          title="같은 이름의 조건이 있어요"
          size="w1"
          onClose={() => setSaving({ ...saving, confirm: false })}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                onClick={() => saveSearch(true)}
              >
                덮어쓰기
              </button>
              <button
                type="button"
                className="btn"
                autoFocus
                onClick={() => setSaving({ ...saving, confirm: false })}
              >
                취소
              </button>
            </>
          }
        >
          <div className="wtext">
            '{saving.name}' 조건을 지금 검색조건으로 덮어쓸까요?
          </div>
        </StockWindow>
      )}
      {saving && !saving.confirm && (
        <StockWindow
          title="검색조건저장"
          error={saving.error}
          onClose={() => setSaving(null)}
          footer={
            <>
              <button
                type="button"
                className="btn dark"
                onClick={() => saveSearch()}
              >
                저장
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => setSaving(null)}
              >
                취소
              </button>
            </>
          }
        >
          <div className="wbox">
            <FormRow label="조건 이름">
              <input
                className="field"
                style={{ width: 260 }}
                aria-label="조건 이름"
                autoFocus
                value={saving.name}
                onChange={(e) => setSaving({ name: e.target.value, error: '' })}
                onKeyDown={enter(() => saveSearch())}
              />
            </FormRow>
          </div>
        </StockWindow>
      )}
    </StockLayout>
  );
}

function DateRange({
  label,
  from,
  to,
  onFrom,
  onTo,
}: {
  label: string;
  from: string;
  to: string;
  onFrom(value: string): void;
  onTo(value: string): void;
}) {
  return (
    <>
      <input
        className="field"
        type="date"
        aria-label={`${label} 시작`}
        value={from}
        onChange={(e) => onFrom(e.target.value)}
      />
      <span className="lbl">-</span>
      <input
        className="field"
        type="date"
        aria-label={`${label} 끝`}
        value={to}
        onChange={(e) => onTo(e.target.value)}
      />
      {(from || to) && (
        <button
          type="button"
          className="btn sm"
          aria-label={`${label} 지우기`}
          onClick={() => {
            onFrom('');
            onTo('');
          }}
        >
          지우기
        </button>
      )}
    </>
  );
}
