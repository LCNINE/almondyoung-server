'use client';

import { useEffect, useMemo, useState } from 'react';
import { usePathname, useRouter, useSearchParams } from 'next/navigation';
import { subDays } from 'date-fns';
import { Plus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { cn } from '@/lib/utils';
import { toLocalDateString } from '@/lib/utils/date';
import { useWarehouses } from '@/lib/services/inventory/queries';
import { usePermissionCheck } from '@/hooks/use-permission';
import {
  useCreateOutboundBatchV2,
  useOutboundBatchesV2,
} from '@/lib/services/orders';
import type { OutboundBatchV2ListItem } from '@/lib/types/dto/fulfillment';
import { BatchStatusBadge } from '../batch-status-badge';
import { CreateBatchDialog } from '../create-batch-dialog';
import { BatchDetailDrawer } from '../batch-detail-drawer';
import { PermissionAction } from '../../../operation-access-feedback';
import { PICKING_METHOD_LABELS } from '@/lib/utils/picking-method';
import {
  BATCH_PERIODS,
  BATCH_TABS,
  type BatchTab,
  batchProgress,
  batchTabOf,
  isEmptyBatch,
  periodRange,
  stalledDays,
} from '../../batch-list-model';

interface SearchForm {
  warehouseId: string;
  period: string | null;
  from: string;
  to: string;
}

function formOfPeriod(form: SearchForm, key: string): SearchForm {
  const period = BATCH_PERIODS.find((entry) => entry.key === key);
  const today = new Date();

  return {
    ...form,
    period: key,
    from: toLocalDateString(subDays(today, period?.days ?? 0)),
    to: toLocalDateString(today),
  };
}

function defaultForm(): SearchForm {
  return formOfPeriod(
    { warehouseId: 'all', period: null, from: '', to: '' },
    '3m'
  );
}

function createdLabel(createdAt: string): string {
  const date = new Date(createdAt);
  const pad = (value: number) => String(value).padStart(2, '0');

  return `${pad(date.getMonth() + 1)}/${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function OutboundBatchesTable() {
  const searchParams = useSearchParams();
  const router = useRouter();
  const pathname = usePathname();
  const { canRun } = usePermissionCheck();
  const { data: warehouses = [] } = useWarehouses();
  const [form, setForm] = useState<SearchForm>(defaultForm);
  const [applied, setApplied] = useState<SearchForm>(() => form);
  const [tab, setTab] = useState<BatchTab>('open');
  const [createOpen, setCreateOpen] = useState(false);
  const [selectedBatchId, setSelectedBatchId] = useState<string | null>(null);
  const [showEmpty, setShowEmpty] = useState(false);
  const {
    data: batches = [],
    isLoading,
    error,
  } = useOutboundBatchesV2({
    warehouseId:
      applied.warehouseId === 'all' ? undefined : applied.warehouseId,
    ...periodRange(applied.from, applied.to),
  });
  const canCreateBatch = canRun(useCreateOutboundBatchV2);

  useEffect(() => {
    const batchId = searchParams.get('batchId');
    if (batchId) setSelectedBatchId(batchId);
  }, [searchParams]);

  const inTab = useMemo(
    () =>
      batches.filter((batch) => tab === 'all' || batchTabOf(batch.status) === tab),
    [batches, tab]
  );
  const emptyCount =
    tab === 'waiting' ? inTab.filter((batch) => isEmptyBatch(batch)).length : 0;
  const rows = useMemo(
    () =>
      inTab
        .filter((batch) => showEmpty || tab !== 'waiting' || !isEmptyBatch(batch))
        .map((batch) => ({ batch, progress: batchProgress(batch) })),
    [inTab, showEmpty, tab]
  );
  const total = rows.reduce(
    (sum, { batch, progress }) => ({
      done: sum.done + progress.done,
      boxes: sum.boxes + progress.total,
      picking: sum.picking + progress.picking,
      packing: sum.packing + progress.packing,
      out: sum.out + progress.out,
      lines: sum.lines + batch.totalItems,
      qty: sum.qty + batch.totalQty,
    }),
    { done: 0, boxes: 0, picking: 0, packing: 0, out: 0, lines: 0, qty: 0 }
  );

  return (
    <div className="flex flex-col gap-3 p-4">
      <div className="flex justify-end">
        <PermissionAction allowed={canCreateBatch}>
          <Button size="sm" onClick={() => setCreateOpen(true)}>
            <Plus className="mr-1.5 h-3.5 w-3.5" />
            배치 생성
          </Button>
        </PermissionAction>
      </div>

      <div className="flex flex-wrap items-center gap-2 rounded-md border bg-gray-50 p-3 text-sm">
        <span className="font-semibold text-gray-600">창고</span>
        <Select
          value={form.warehouseId}
          onValueChange={(warehouseId) => setForm({ ...form, warehouseId })}
        >
          <SelectTrigger className="h-8 w-44 bg-white">
            <SelectValue placeholder="전체 창고" />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">전체 창고</SelectItem>
            {warehouses.map((warehouse) => (
              <SelectItem key={warehouse.id} value={warehouse.id}>
                {warehouse.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        <span className="ml-3 font-semibold text-gray-600">생성일</span>
        <Input
          type="date"
          aria-label="시작일"
          className="h-8 w-36 bg-white"
          value={form.from}
          onChange={(event) =>
            setForm({ ...form, period: null, from: event.target.value })
          }
        />
        <span className="text-gray-500">~</span>
        <Input
          type="date"
          aria-label="종료일"
          className="h-8 w-36 bg-white"
          value={form.to}
          onChange={(event) =>
            setForm({ ...form, period: null, to: event.target.value })
          }
        />
        {[...BATCH_PERIODS].reverse().map((period) => (
          <button
            key={period.key}
            type="button"
            aria-pressed={form.period === period.key}
            onClick={() => setForm(formOfPeriod(form, period.key))}
            className={cn(
              'h-8 rounded border bg-white px-2.5 text-xs',
              form.period === period.key
                ? 'border-gray-700 font-bold text-gray-900'
                : 'border-gray-300 text-gray-600'
            )}
          >
            {period.label}
          </button>
        ))}
        <Button
          size="sm"
          className="ml-auto h-8 px-5"
          disabled={!form.from || !form.to || form.from > form.to}
          onClick={() => setApplied(form)}
        >
          검색
        </Button>
      </div>

      <div className="flex border-b">
        {BATCH_TABS.map((entry) => (
          <button
            key={entry.key}
            type="button"
            aria-pressed={tab === entry.key}
            onClick={() => setTab(entry.key)}
            className={cn(
              '-mb-px border-b-2 px-4 py-2 text-sm',
              tab === entry.key
                ? 'border-[#1c84c6] font-semibold text-gray-900'
                : 'border-transparent text-gray-500'
            )}
          >
            {entry.label}{' '}
            <span className="font-bold">
              {
                batches.filter(
                  (batch) =>
                    entry.key === 'all' ||
                    batchTabOf(batch.status) === entry.key
                ).length
              }
            </span>
          </button>
        ))}
      </div>

      {isLoading ? (
        <p className="py-8 text-center text-sm text-muted-foreground">
          배치를 불러오는 중…
        </p>
      ) : error ? (
        <p className="py-8 text-center text-sm text-destructive">
          배치 목록을 불러오지 못했습니다.
        </p>
      ) : (
        <div className="overflow-auto rounded border">
          <Table className="text-[13px] [&_td]:py-1.5 [&_th]:h-9">
            <TableHeader>
              <TableRow className="bg-gray-50">
                <TableHead>배치</TableHead>
                <TableHead>생성</TableHead>
                <TableHead>피킹 방식</TableHead>
                <TableHead>상태</TableHead>
                <TableHead className="w-56">상자 진행</TableHead>
                <TableHead className="text-right">피킹 중</TableHead>
                <TableHead className="text-right">포장</TableHead>
                <TableHead className="text-right">빠짐</TableHead>
                <TableHead className="text-right">라인</TableHead>
                <TableHead className="text-right">수량</TableHead>
                <TableHead />
              </TableRow>
            </TableHeader>
            <TableBody>
              {rows.length === 0 && (
                <TableRow>
                  <TableCell
                    colSpan={11}
                    className="py-8 text-center text-muted-foreground"
                  >
                    이 조건에 맞는 배치가 없어요.
                  </TableCell>
                </TableRow>
              )}
              {rows.map(({ batch, progress }) => (
                <BatchRow
                  key={batch.id}
                  batch={batch}
                  progress={progress}
                  onOpen={() => setSelectedBatchId(batch.id)}
                />
              ))}
              {emptyCount > 0 && (
                <TableRow>
                  <TableCell colSpan={11} className="p-0">
                    <button
                      type="button"
                      aria-expanded={showEmpty}
                      onClick={() => setShowEmpty((value) => !value)}
                      className="h-9 w-full bg-gray-50 text-xs text-gray-600 hover:bg-gray-100"
                    >
                      {showEmpty
                        ? `빈 배치 ${emptyCount}개 접기`
                        : `빈 배치 ${emptyCount}개 보기 · 상자가 없는 시작 전 배치`}
                    </button>
                  </TableCell>
                </TableRow>
              )}
              <TableRow className="bg-gray-50 font-bold">
                <TableCell colSpan={4}>합계 {rows.length}개 배치</TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.done} / {total.boxes}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.picking}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.packing}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.out}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.lines}
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  {total.qty}
                </TableCell>
                <TableCell />
              </TableRow>
            </TableBody>
          </Table>
        </div>
      )}

      {canCreateBatch && (
        <CreateBatchDialog open={createOpen} onOpenChange={setCreateOpen} />
      )}
      {selectedBatchId && (
        <BatchDetailDrawer
          batchId={selectedBatchId}
          open
          onOpenChange={(open) => {
            if (open) return;

            setSelectedBatchId(null);

            if (searchParams.get('batchId')) router.replace(pathname);
          }}
        />
      )}
    </div>
  );
}

function BatchRow({
  batch,
  progress,
  onOpen,
}: {
  batch: OutboundBatchV2ListItem;
  progress: ReturnType<typeof batchProgress>;
  onOpen: () => void;
}) {
  const stalled = stalledDays(batch);

  return (
    <TableRow className={cn(isEmptyBatch(batch) && 'bg-gray-50/60 text-gray-500')}>
      <TableCell>
        <p className="font-semibold">{batch.name || batch.batchNumber}</p>
        <p className="font-mono text-[11px] text-muted-foreground">
          {batch.batchNumber}
        </p>
      </TableCell>
      <TableCell className="text-gray-600">
        {createdLabel(batch.createdAt)}
      </TableCell>
      <TableCell>{PICKING_METHOD_LABELS[batch.pickingMethod]}</TableCell>
      <TableCell>
        <BatchStatusBadge status={batch.status} />
        {stalled !== null && (
          <p className="text-[11px] font-semibold text-gray-700">
            {stalled}일째 멈춤
          </p>
        )}
      </TableCell>
      <TableCell>
        <div className="flex items-center gap-2">
          <div className="h-1.5 flex-1 overflow-hidden rounded bg-gray-200">
            <div
              className="h-full bg-[#1c84c6]"
              style={{ width: `${progress.percent}%` }}
            />
          </div>
          <span className="min-w-12 text-right text-xs tabular-nums text-gray-700">
            {progress.done} / {progress.total}
          </span>
        </div>
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {progress.picking}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {progress.packing}
      </TableCell>
      <TableCell className="text-right tabular-nums">{progress.out}</TableCell>
      <TableCell className="text-right tabular-nums">
        {batch.totalItems}
      </TableCell>
      <TableCell className="text-right tabular-nums">
        {batch.totalQty}
      </TableCell>
      <TableCell className="text-right">
        <Button
          size="sm"
          variant="outline"
          className="h-7 px-2.5 text-xs"
          onClick={onOpen}
        >
          내역보기
        </Button>
      </TableCell>
    </TableRow>
  );
}
