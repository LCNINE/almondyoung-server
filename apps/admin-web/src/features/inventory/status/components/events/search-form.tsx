'use client';

import { useState, type ReactNode } from 'react';
import { usePermissionCheck } from '@/hooks/use-permission';
import { useStockSummarySuppliers } from '@/lib/services/inventory';
import {
  STAFF_CANDIDATE_LIMIT,
  useAdminUsers,
} from '@/lib/services/users/queries';
import type {
  StockEventNoteStatus,
  StockEventSearchBy,
  WarehouseDto,
} from '@/lib/types/dto/inventory';
import { cn } from '@/lib/utils/ui';
import { EVENT_TYPES } from '../../utils/event-row';
import {
  PERIODS,
  pickPeriod,
  type EventDraft,
  type Period,
  type PeriodKind,
} from '../../utils/event-search';
import { INPUT, Select } from '../filter-box';

const SEARCH_BY: { value: StockEventSearchBy; label: string }[] = [
  { value: 'all', label: '통합검색' },
  { value: 'supplier', label: '공급처명' },
  { value: 'product', label: '상품명' },
  { value: 'option', label: '옵션' },
  { value: 'barcode', label: '바코드번호' },
];

const NOTE_STATUSES: { value: StockEventNoteStatus | ''; label: string }[] = [
  { value: '', label: '작업메모' },
  { value: 'none', label: '미지정' },
  { value: 'in_progress', label: '처리중' },
  { value: 'done', label: '처리완료' },
];

export const CONTROL = cn(INPUT, 'h-[25px] border-[#bbb]');
export const FIND_BUTTON =
  'h-[34px] rounded-[3px] bg-[#0a4b93] px-5 text-[15px] text-white disabled:cursor-not-allowed disabled:opacity-50';
const CHECK =
  'size-3.5 appearance-none border border-[#bbb] bg-white checked:border-[#1c84c6] checked:bg-[#1c84c6] disabled:opacity-50';
const RADIO =
  'size-3.5 appearance-none rounded-full border border-[#888] bg-white checked:border-4 checked:border-[#0b6ff0] disabled:opacity-50';

export function SearchForm({
  draft,
  warehouses,
  pendingOnly,
  pendingHint,
  error,
  busy,
  canRead,
  onChange,
  onPendingOnly,
  onSearch,
}: {
  draft: EventDraft;
  warehouses: WarehouseDto[];
  pendingOnly: boolean;
  pendingHint: string;
  error: string;
  busy: boolean;
  canRead: boolean;
  onChange: (change: Partial<EventDraft>) => void;
  onPendingOnly: (next: boolean) => void;
  onSearch: () => void;
}) {
  const [more, setMore] = useState(false);

  return (
    <form
      className="text-[13px] text-[#222]"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch();
      }}
    >
      <div className="border-t-2 border-t-[#066d9b]">
        <Line label="검색">
          <Select
            label="검색 기준"
            className={CONTROL}
            value={pendingOnly ? 'all' : draft.searchBy}
            disabled={pendingOnly}
            options={SEARCH_BY}
            onChange={(searchBy) => onChange({ searchBy })}
          />
          <input
            className={cn(CONTROL, 'w-[400px] max-w-full')}
            aria-label="검색어"
            placeholder={pendingOnly ? '상품명, 옵션명' : undefined}
            value={draft.search}
            onChange={(e) => onChange({ search: e.target.value })}
          />
        </Line>
        <Line label="입출고일">
          <PeriodPicker
            label="입출고일"
            period={draft.occurred}
            disabled={pendingOnly}
            onChange={(occurred) => onChange({ occurred })}
          />
        </Line>
        <Line label="입력일시">
          <PeriodPicker
            label="입력일시"
            period={draft.recorded}
            disabled={pendingOnly}
            onChange={(recorded) => onChange({ recorded })}
          />
          <label className="mr-1 inline-flex items-center gap-1">
            <input
              type="checkbox"
              className={CHECK}
              checked={pendingOnly}
              disabled={busy}
              onChange={(e) => onPendingOnly(e.target.checked)}
            />
            선반에 안 넣은 것만
          </label>
          {pendingOnly && <span className="text-[#6b7280]">{pendingHint}</span>}
        </Line>
        <button
          type="button"
          className="block h-[19px] w-full border-b border-[#dbdbdb] bg-[#eee] text-[11px] font-bold"
          aria-expanded={more}
          onClick={() => setMore(!more)}
        >
          확장필터 <span aria-hidden>{more ? '▴' : '▾'}</span>
        </button>
        {more && (
          <MoreFilters
            draft={draft}
            warehouses={warehouses}
            pendingOnly={pendingOnly}
            onChange={onChange}
          />
        )}
        {error && (
          <p role="alert" className="px-5 py-2 text-[#a94442]">
            {error}
          </p>
        )}
      </div>
      <p className="mt-4 mb-2.5 text-center">
        <button
          type="submit"
          className={FIND_BUTTON}
          disabled={busy || !canRead}
        >
          검색
        </button>
      </p>
    </form>
  );
}

function MoreFilters({
  draft,
  warehouses,
  pendingOnly,
  onChange,
}: {
  draft: EventDraft;
  warehouses: WarehouseDto[];
  pendingOnly: boolean;
  onChange: (change: Partial<EventDraft>) => void;
}) {
  const { can } = usePermissionCheck();
  const canReadStaff = can(['customer.profile.read']);
  const { data: suppliers } = useStockSummarySuppliers();
  const { data: staff } = useAdminUsers(
    { audience: 'staff', limit: STAFF_CANDIDATE_LIMIT },
    { enabled: canReadStaff }
  );
  const workers = canReadStaff ? (staff?.data ?? []) : [];
  const missing =
    !!draft.warehouseId &&
    !warehouses.some((item) => item.id === draft.warehouseId);

  return (
    <>
      <Line label="공급처">
        <Select
          label="공급처"
          className={CONTROL}
          value={pendingOnly ? '' : draft.supplierId}
          disabled={pendingOnly}
          options={[
            { value: '', label: '전체공급처' },
            ...(suppliers?.data ?? []).map((item) => ({
              value: item.id,
              label: item.name,
            })),
          ]}
          onChange={(supplierId) => onChange({ supplierId })}
        />
      </Line>
      <Line label="구분">
        <Select
          label="창고"
          className={CONTROL}
          value={draft.warehouseId}
          options={[
            { value: '', label: '창고선택' },
            ...warehouses.map((item) => ({ value: item.id, label: item.name })),
            ...(missing
              ? [{ value: draft.warehouseId, label: '선택한 창고' }]
              : []),
          ]}
          onChange={(warehouseId) => onChange({ warehouseId })}
        />
        <Select
          label="입출고구분"
          className={CONTROL}
          value={pendingOnly ? 'in' : draft.type}
          disabled={pendingOnly}
          options={EVENT_TYPES}
          onChange={(type) => onChange({ type })}
        />
        <Select
          label="작업메모"
          className={CONTROL}
          value={pendingOnly ? '' : draft.noteStatus}
          disabled={pendingOnly}
          options={NOTE_STATUSES}
          onChange={(noteStatus) => onChange({ noteStatus })}
        />
        <Select
          label="작업자"
          className={CONTROL}
          value={pendingOnly ? '' : draft.actorId}
          disabled={pendingOnly || !canReadStaff}
          options={[
            { value: '', label: '전체작업자' },
            ...workers.map((user) => ({
              value: user.id,
              label: user.username || user.loginId,
            })),
          ]}
          onChange={(actorId) => onChange({ actorId })}
        />
      </Line>
    </>
  );
}

export function PeriodPicker({
  label,
  periods = PERIODS,
  period,
  disabled = false,
  onChange,
}: {
  label: string;
  periods?: readonly { kind: PeriodKind; label: string }[];
  period: Period;
  disabled?: boolean;
  onChange: (period: Period) => void;
}) {
  const typed = period.kind === 'custom';
  const dateProps = {
    type: typed ? 'date' : 'text',
    className: cn(CONTROL, typed ? 'w-[128px]' : 'w-[92px] px-1 text-center'),
    disabled: disabled || !typed,
  };

  return (
    <span
      role="radiogroup"
      aria-label={label}
      className="flex flex-wrap items-center gap-1"
    >
      {periods.map((item) => (
        <label key={item.kind} className="mr-1 inline-flex items-center gap-1">
          <input
            type="radio"
            className={RADIO}
            name={label}
            checked={period.kind === item.kind}
            disabled={disabled}
            onChange={() => onChange(pickPeriod(period, item.kind))}
          />
          {item.label}
        </label>
      ))}
      <input
        {...dateProps}
        aria-label={`${label} 시작일`}
        value={period.from}
        onChange={(e) => onChange({ ...period, from: e.target.value })}
      />
      ~
      <input
        {...dateProps}
        aria-label={`${label} 종료일`}
        value={period.to}
        onChange={(e) => onChange({ ...period, to: e.target.value })}
      />
    </span>
  );
}

export function Line({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex min-h-[33px] border-b border-[#dbdbdb]">
      <b className="w-[180px] shrink-0 border-r border-[#dbdbdb] bg-[#f5f5f5] px-5 py-[7px]">
        {label}
      </b>
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1 px-5 py-[3px]">
        {children}
      </div>
    </div>
  );
}
