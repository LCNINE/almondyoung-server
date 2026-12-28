'use client';

import { useState, type ReactNode } from 'react';
import { Loader2, X } from 'lucide-react';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover';
import {
  LIST_BUTTON,
  LIST_BUTTON_PRIMARY,
  LIST_INPUT,
} from '@/components/common/list-styles';
import {
  useStockSummarySuppliers,
  useWarehouses,
} from '@/lib/services/inventory';
import type { StockSaleStatus, StockSoldOut } from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import {
  readStockState,
  SEARCH_BY,
  STOCK_FILTERS,
  writeStockState,
  type StockListState,
} from '../../utils/stock-query';
import {
  readSavedSearches,
  savedSearchState,
  saveSearches,
  type SavedSearch,
} from '../../utils/storage';
import { SaveDialog } from './save-dialog';

type Terms = Omit<
  StockListState,
  'warehouseId' | 'queue' | 'sort' | 'optionSort' | 'page'
>;
type Option<T extends string> = { value: T; label: string };

export const INPUT = cn(LIST_INPUT, 'h-7 px-2 text-[13px]');

const SALE_STATUSES: Option<StockSaleStatus | ''>[] = [
  { value: '', label: '판매상태' },
  { value: 'on_sale', label: '판매중' },
  { value: 'not_on_sale', label: '미판매' },
];

const SOLD_OUTS: Option<StockSoldOut | ''>[] = [
  { value: '', label: '전체품절여부' },
  { value: 'none', label: '미품절' },
  { value: 'partial', label: '일부품절' },
  { value: 'all', label: '전체품절' },
];

const HELP = [
  {
    title: '통합검색',
    text: '상품명·옵션명·상품코드에 검색어가 들어간 상품을 보여 줘요',
  },
  {
    title: '표기 방식',
    text: '여러 개를 누르면 모두 해당하는 상품만 보여 줘요',
  },
  {
    title: '목록 색',
    text: '살색 줄은 미발송을 빼면 안정재고보다 적은 옵션이에요',
  },
];

const EMPTY: StockListState = readStockState(new URLSearchParams());

const termsOf = ({
  warehouseId: _warehouseId,
  queue: _queue,
  sort: _sort,
  optionSort: _optionSort,
  page: _page,
  ...terms
}: StockListState): Terms => terms;

const termsKey = (terms: Terms) =>
  writeStockState({ ...terms, queue: [], page: 1 }).toString();

const hasSecond = (terms: Terms) => !!(terms.search2 || terms.optionSearch2);

export function FilterBox({
  state,
  searching,
  onApply,
}: {
  state: StockListState;
  searching: boolean;
  onApply: (next: StockListState) => void;
}) {
  const { data: warehouses = [] } = useWarehouses();
  const { data: suppliers } = useStockSummarySuppliers();
  const [draft, setDraft] = useState<Terms>(() => termsOf(state));
  const [more, setMore] = useState(() => hasSecond(state));
  const [saved, setSaved] = useState<SavedSearch[]>([]);
  const [saving, setSaving] = useState(false);

  const applied = termsKey(termsOf(state));
  const [shown, setShown] = useState(applied);
  const [expected, setExpected] = useState<string | null>(null);

  const fill = (terms: Terms) => {
    setDraft(terms);
    setMore(hasSecond(terms));
  };

  if (shown !== applied) {
    setShown(applied);
    setExpected(null);

    if (applied !== expected && termsKey(draft) !== applied) {
      fill(termsOf(state));
    }
  }

  const supplierList = suppliers?.data ?? [];
  const supplierMissing =
    !!draft.supplierId &&
    !supplierList.some((item) => item.id === draft.supplierId);

  const set = (change: Partial<Terms>) =>
    setDraft((prev) => ({ ...prev, ...change }));
  const apply = (change: Partial<StockListState>) =>
    onApply({ ...state, ...change, page: 1 });

  const toggleMore = () => {
    if (!more) return setMore(true);

    const cleared = {
      search2: undefined,
      searchBy2: 'all',
      optionSearch2: undefined,
    } satisfies Partial<Terms>;

    setMore(false);
    set(cleared);

    if (hasSecond(state)) {
      setExpected(termsKey({ ...termsOf(state), ...cleared }));
      apply(cleared);
    }
  };

  const store = (next: SavedSearch[], text: string) => {
    if (!saveSearches(next)) {
      toast.error('이 브라우저에는 검색조건을 저장할 수 없어요');

      return;
    }

    setSaved(next);
    toast.success(text);
  };

  const save = (name: string) => {
    const query = writeStockState({
      ...state,
      ...draft,
      warehouseId: undefined,
      page: 1,
    }).toString();
    const entry = { name, query };
    const list = readSavedSearches();

    store(
      list.some((item) => item.name === name)
        ? list.map((item) => (item.name === name ? entry : item))
        : [...list, entry],
      '검색조건을 저장했어요'
    );
    setSaving(false);
  };

  const load = (item: SavedSearch) => {
    const next = savedSearchState(item, state.warehouseId);

    fill(termsOf(next));
    onApply(next);
  };

  return (
    <>
      <form
        className="border border-t-2 border-[#dbdbdb] border-t-[#066d9b] text-[13px] text-[#222]"
        onSubmit={(e) => {
          e.preventDefault();
          apply(draft);
        }}
      >
        <Row label="키워드">
          <Select
            label="검색 기준"
            value={draft.searchBy ?? 'all'}
            options={SEARCH_BY}
            onChange={(searchBy) => set({ searchBy })}
          />
          <input
            className={cn(INPUT, 'flex-[2_1_260px]')}
            aria-label="검색어"
            placeholder="검색어를 입력하세요"
            value={draft.search ?? ''}
            onChange={(e) => set({ search: e.target.value })}
          />
          <input
            className={cn(INPUT, 'flex-[1_1_160px]')}
            aria-label="옵션 검색"
            placeholder="옵션 검색"
            value={draft.optionSearch ?? ''}
            onChange={(e) => set({ optionSearch: e.target.value })}
          />
          <button
            type="button"
            className={cn(LIST_BUTTON, 'h-7')}
            aria-expanded={more}
            aria-label={more ? '검색 칸 빼기' : '검색 칸 추가'}
            onClick={toggleMore}
          >
            {more ? '-' : '+'}
          </button>
          {more && (
            <div className="flex basis-full flex-wrap gap-1.5">
              <Select
                label="두 번째 검색 기준"
                value={draft.searchBy2 ?? 'all'}
                options={SEARCH_BY}
                onChange={(searchBy2) => set({ searchBy2 })}
              />
              <input
                className={cn(INPUT, 'flex-[2_1_260px]')}
                aria-label="두 번째 검색어"
                placeholder="검색어를 입력하세요"
                value={draft.search2 ?? ''}
                onChange={(e) => set({ search2: e.target.value })}
              />
              <input
                className={cn(INPUT, 'flex-[1_1_160px]')}
                aria-label="두 번째 옵션 검색"
                placeholder="옵션 검색"
                value={draft.optionSearch2 ?? ''}
                onChange={(e) => set({ optionSearch2: e.target.value })}
              />
            </div>
          )}
        </Row>

        <Row label="조건">
          <Select
            label="창고"
            value={state.warehouseId ?? ''}
            options={[
              ...(warehouses.some((item) => item.id === state.warehouseId)
                ? []
                : [{ value: state.warehouseId ?? '', label: '창고 선택' }]),
              ...warehouses.map((item) => ({
                value: item.id,
                label: item.name,
              })),
            ]}
            onChange={(warehouseId) => warehouseId && apply({ warehouseId })}
          />
          <Select
            label="공급처"
            value={draft.supplierId ?? ''}
            options={[
              { value: '', label: '공급처 전체' },
              ...supplierList.map((item) => ({
                value: item.id,
                label: item.name,
              })),
              ...(supplierMissing && draft.supplierId
                ? [{ value: draft.supplierId, label: '선택한 공급처' }]
                : []),
            ]}
            onChange={(id) => set({ supplierId: id || undefined })}
          />
          <Select
            label="판매상태"
            value={draft.saleStatus ?? ''}
            options={SALE_STATUSES}
            onChange={(value) => set({ saleStatus: value || undefined })}
          />
          <Select
            label="전체품절여부"
            value={draft.soldOut ?? ''}
            options={SOLD_OUTS}
            onChange={(value) => set({ soldOut: value || undefined })}
          />
          <DateRange
            label="상품등록일자"
            from={draft.registeredFrom}
            to={draft.registeredTo}
            onFrom={(registeredFrom) => set({ registeredFrom })}
            onTo={(registeredTo) => set({ registeredTo })}
          />
          <DateRange
            label="입고예정일"
            from={draft.restockFrom}
            to={draft.restockTo}
            onFrom={(restockFrom) => set({ restockFrom })}
            onTo={(restockTo) => set({ restockTo })}
          />
        </Row>

        <Row label="표기 방식" className="gap-x-4 gap-y-[5px]">
          {STOCK_FILTERS.map(({ value, label }) => (
            <label key={value} className="flex items-center gap-1">
              <input
                type="checkbox"
                checked={state.queue.includes(value)}
                onChange={(e) =>
                  apply({
                    queue: e.target.checked
                      ? [...state.queue, value]
                      : state.queue.filter((item) => item !== value),
                  })
                }
              />
              {label}
            </label>
          ))}
        </Row>

        <div className="flex flex-wrap justify-center gap-1.5 p-2.5">
          <button
            type="submit"
            className={cn(
              LIST_BUTTON_PRIMARY,
              'w-[122px] justify-center gap-1.5'
            )}
            disabled={searching}
            aria-busy={searching}
          >
            {searching && (
              <Loader2 className="size-4 animate-spin" aria-hidden />
            )}
            {searching ? '검색중...' : '검색'}
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={() => {
              fill(termsOf(EMPTY));
              onApply({ ...EMPTY, warehouseId: state.warehouseId });
            }}
          >
            초기화
          </button>
          <button
            type="button"
            className={LIST_BUTTON}
            onClick={() => setSaving(true)}
          >
            검색조건저장
          </button>

          <DropdownMenu
            modal={false}
            onOpenChange={(open) => open && setSaved(readSavedSearches())}
          >
            <DropdownMenuTrigger asChild>
              <button type="button" className={LIST_BUTTON}>
                저장된 조건 ▾
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="min-w-[200px]">
              {saved.length === 0 && (
                <p className="px-2 py-1.5 text-[13px] text-[#555]">
                  저장된 조건이 없습니다
                </p>
              )}
              {saved.map((item) => (
                <div key={item.name} className="flex">
                  <DropdownMenuItem
                    className="flex-1 text-[13px]"
                    onSelect={() => load(item)}
                  >
                    {item.name}
                  </DropdownMenuItem>
                  <DropdownMenuItem
                    aria-label={`${item.name} 조건 지우기`}
                    onSelect={() =>
                      store(
                        readSavedSearches().filter(
                          (other) => other.name !== item.name
                        ),
                        `'${item.name}' 조건을 지웠어요`
                      )
                    }
                  >
                    <X className="size-3.5" />
                  </DropdownMenuItem>
                </div>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>

          <Popover>
            <PopoverTrigger asChild>
              <button type="button" className={LIST_BUTTON}>
                도움말 ▾
              </button>
            </PopoverTrigger>
            <PopoverContent
              align="start"
              className="w-auto max-w-[420px] space-y-2 p-3 text-[13px]"
            >
              {HELP.map(({ title, text }) => (
                <div key={title}>
                  <b>{title}</b>
                  <p>{text}</p>
                </div>
              ))}
            </PopoverContent>
          </Popover>
        </div>
      </form>

      {saving && (
        <SaveDialog
          names={readSavedSearches().map((item) => item.name)}
          onSave={save}
          onClose={() => setSaving(false)}
        />
      )}
    </>
  );
}

export function Row({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div className="flex border-b border-[#dbdbdb]">
      <b className="w-[92px] shrink-0 border-r border-[#dbdbdb] bg-[#f8f8f8] px-3 py-[9px]">
        {label}
      </b>
      <div
        className={cn(
          'flex min-w-0 flex-1 flex-wrap items-center gap-1.5 px-3 py-[5px]',
          className
        )}
      >
        {children}
      </div>
    </div>
  );
}

export function Select<T extends string>({
  label,
  value,
  options,
  disabled,
  className,
  onChange,
}: {
  label: string;
  value: T;
  options: readonly Option<T>[];
  disabled?: boolean;
  className?: string;
  onChange: (value: T) => void;
}) {
  return (
    <select
      className={cn(INPUT, className)}
      aria-label={label}
      disabled={disabled}
      value={value}
      onChange={(e) => {
        const next = options.find((item) => item.value === e.target.value);

        if (next) onChange(next.value);
      }}
    >
      {options.map((item) => (
        <option key={item.value} value={item.value}>
          {item.label}
        </option>
      ))}
    </select>
  );
}

export function DateRange({
  label,
  showLabel = true,
  from,
  to,
  disabled,
  onFrom,
  onTo,
}: {
  label: string;
  showLabel?: boolean;
  from: string | undefined;
  to: string | undefined;
  disabled?: boolean;
  onFrom: (value: string | undefined) => void;
  onTo: (value: string | undefined) => void;
}) {
  return (
    <span className="flex items-center gap-1">
      {showLabel && label}
      <input
        className={INPUT}
        type="date"
        aria-label={`${label} 시작`}
        disabled={disabled}
        value={from ?? ''}
        onChange={(e) => onFrom(e.target.value || undefined)}
      />
      ~
      <input
        className={INPUT}
        type="date"
        aria-label={`${label} 끝`}
        disabled={disabled}
        value={to ?? ''}
        onChange={(e) => onTo(e.target.value || undefined)}
      />
    </span>
  );
}
