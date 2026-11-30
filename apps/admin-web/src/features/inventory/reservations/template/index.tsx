'use client';

import { useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { parseServerError } from '@/lib/api/server-error';
import {
  useReservationsByTarget,
  useReservationSummary,
} from '@/lib/services/inventory';
import type { ReservationTargetType } from '@/lib/types/dto/inventory';
import { ReservationsTable } from '../components/reservations-table';
import { ReservationSummaryTable } from '../components/summary-table';
import { ReconcileReservationsButton } from '../components/reconcile-reservations-button';
import { SkuReservationSearch } from '../components/sku-reservation-search';
import { OrderReservationSearch } from '../components/order-reservation-search';

type SearchMode = 'sku' | 'order' | 'target' | 'summary';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const TARGET_ID_GUIDANCE =
  '대상 ID는 UUID 형식의 내부 번호를 입력해 주세요. 주문번호는 주문번호 검색 탭에서 찾을 수 있어요.';
const WAREHOUSE_ID_GUIDANCE =
  '창고 ID는 UUID 형식의 내부 번호를 입력해 주세요. 창고 이름은 SKU 검색 탭에서 창고를 선택해 주세요.';

export default function ReservationsTemplate() {
  const [mode, setMode] = useState<SearchMode>('sku');

  const [targetType, setTargetType] =
    useState<ReservationTargetType>('FULFILLMENT_ORDER');
  const [targetId, setTargetId] = useState('');
  const [committedTargetType, setCommittedTargetType] =
    useState<ReservationTargetType>('FULFILLMENT_ORDER');
  const [committedTargetId, setCommittedTargetId] = useState('');
  const [targetInputError, setTargetInputError] = useState('');

  const [summaryWarehouseId, setSummaryWarehouseId] = useState('');
  const [committedSummaryWarehouseId, setCommittedSummaryWarehouseId] =
    useState('');
  const [summaryInputError, setSummaryInputError] = useState('');

  const targetQuery = useReservationsByTarget(
    committedTargetType,
    committedTargetId
  );
  const summaryQuery = useReservationSummary(committedSummaryWarehouseId);

  const handleTargetSearch = () => {
    const trimmedId = targetId.trim();
    if (!UUID_PATTERN.test(trimmedId)) {
      setCommittedTargetId('');
      setTargetInputError(TARGET_ID_GUIDANCE);
      return;
    }

    setTargetId(trimmedId);
    setTargetInputError('');
    setCommittedTargetType(targetType);
    setCommittedTargetId(trimmedId);
  };

  const handleSummarySearch = () => {
    const trimmedId = summaryWarehouseId.trim();
    if (!UUID_PATTERN.test(trimmedId)) {
      setCommittedSummaryWarehouseId('');
      setSummaryInputError(WAREHOUSE_ID_GUIDANCE);
      return;
    }

    setSummaryWarehouseId(trimmedId);
    setSummaryInputError('');
    setCommittedSummaryWarehouseId(trimmedId);
  };

  const targetError = targetQuery.isError
    ? parseServerError(targetQuery.error)
    : null;
  const summaryError = summaryQuery.isError
    ? parseServerError(summaryQuery.error)
    : null;

  return (
    <Container>
      <Header
        title="재고 예약"
        subtitle="SKU · 주문 · 창고별 재고 예약을 모니터링하고 관리합니다."
        right={<ReconcileReservationsButton />}
      />

      <div className="px-4 pt-4">
        <div className="flex gap-1 overflow-x-auto border-b">
          {(['sku', 'order', 'target', 'summary'] as SearchMode[]).map((m) => (
            <button
              key={m}
              className={`shrink-0 px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
                mode === m
                  ? 'border-foreground text-foreground'
                  : 'border-transparent text-muted-foreground hover:text-foreground'
              }`}
              onClick={() => setMode(m)}
            >
              {m === 'sku'
                ? 'SKU 검색'
                : m === 'order'
                  ? '주문번호 검색'
                  : m === 'target'
                    ? 'Target 검색'
                    : '창고 요약'}
            </button>
          ))}
        </div>

        <div className="mt-4">
          {mode === 'target' && (
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <div className="w-full space-y-1 sm:w-auto">
                <Label className="text-xs">대상 타입</Label>
                <select
                  value={targetType}
                  onChange={(e) => {
                    setTargetType(e.target.value as ReservationTargetType);
                    setCommittedTargetId('');
                    setTargetInputError('');
                  }}
                  className="flex h-9 w-48 rounded-md border border-input bg-transparent px-3 py-1 text-sm shadow-sm transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                >
                  <option value="FULFILLMENT_ORDER">풀필먼트 주문</option>
                  <option value="MOVEMENT_TASK">이동 작업</option>
                </select>
              </div>
              <div className="w-full space-y-1 sm:w-auto">
                <Label className="text-xs">대상 ID</Label>
                <Input
                  value={targetId}
                  onChange={(e) => {
                    setTargetId(e.target.value);
                    setCommittedTargetId('');
                    setTargetInputError('');
                  }}
                  placeholder="대상 ID 입력"
                  className="w-full sm:w-64"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleTargetSearch();
                  }}
                />
              </div>
              <Button size="sm" onClick={handleTargetSearch}>
                검색
              </Button>
            </div>
          )}

          {mode === 'summary' && (
            <div className="mb-4 flex flex-wrap items-end gap-3">
              <div className="w-full space-y-1 sm:w-auto">
                <Label className="text-xs">창고 ID</Label>
                <Input
                  value={summaryWarehouseId}
                  onChange={(e) => {
                    setSummaryWarehouseId(e.target.value);
                    setCommittedSummaryWarehouseId('');
                    setSummaryInputError('');
                  }}
                  placeholder="창고 ID 입력"
                  className="w-full sm:w-64"
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') handleSummarySearch();
                  }}
                />
              </div>
              <Button size="sm" onClick={handleSummarySearch}>
                검색
              </Button>
            </div>
          )}
        </div>
      </div>

      <div hidden={mode !== 'sku'}>
        <SkuReservationSearch />
      </div>
      <div hidden={mode !== 'order'}>
        <OrderReservationSearch />
      </div>
      {mode === 'target' && (
        <>
          {targetInputError || !committedTargetId ? (
            <p role="status" className="px-4 text-sm text-muted-foreground">
              {targetInputError || TARGET_ID_GUIDANCE}
            </p>
          ) : targetQuery.isFetching || targetQuery.isPending ? (
            <p role="status" className="px-4 text-sm">
              대상 예약을 조회하고 있습니다.
            </p>
          ) : targetError ? (
            <p role="alert" className="px-4 text-sm text-destructive">
              {targetError.denied
                ? '대상 예약 조회 권한이 없습니다.'
                : '대상 예약 조회에 실패했습니다. 다시 검색해 주세요.'}
            </p>
          ) : targetQuery.isSuccess ? (
            <ReservationsTable data={targetQuery.data} isLoading={false} />
          ) : null}
        </>
      )}
      {mode === 'summary' && (
        <>
          {summaryInputError || !committedSummaryWarehouseId ? (
            <p role="status" className="px-4 text-sm text-muted-foreground">
              {summaryInputError || WAREHOUSE_ID_GUIDANCE}
            </p>
          ) : summaryQuery.isFetching || summaryQuery.isPending ? (
            <p role="status" className="px-4 text-sm">
              창고 예약 요약을 조회하고 있습니다.
            </p>
          ) : summaryError ? (
            <p role="alert" className="px-4 text-sm text-destructive">
              {summaryError.denied
                ? '창고 예약 요약 조회 권한이 없습니다.'
                : '창고 예약 요약 조회에 실패했습니다. 다시 검색해 주세요.'}
            </p>
          ) : summaryQuery.isSuccess ? (
            <ReservationSummaryTable
              data={summaryQuery.data}
              isLoading={false}
            />
          ) : null}
        </>
      )}
    </Container>
  );
}
