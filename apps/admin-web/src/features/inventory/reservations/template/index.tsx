'use client';

import { useState } from 'react';
import { Container } from '@/components/admin-ui-experimental/common/container/container';
import { Header } from '@/components/admin-ui-experimental/common/header/header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { useReservationSummary } from '@/lib/services/inventory';
import { ReservationsTable } from '../components/reservations-table';
import { ReservationSummaryTable } from '../components/summary-table';
import { SkuReservationSearch } from '../components/sku-reservation-search';
import { OrderReservationSearch } from '../components/order-reservation-search';

type SearchMode = 'sku' | 'order' | 'summary';

export default function ReservationsTemplate() {
  const [mode, setMode] = useState<SearchMode>('sku');

  const [summaryWarehouseId, setSummaryWarehouseId] = useState('');
  const [committedSummaryWarehouseId, setCommittedSummaryWarehouseId] =
    useState('');

  const { data: summaryData = [], isLoading: isSummaryLoading } =
    useReservationSummary(committedSummaryWarehouseId);

  const handleSummarySearch = () => {
    setCommittedSummaryWarehouseId(summaryWarehouseId);
  };

  return (
    <Container>
      <Header
        title="재고 예약"
        subtitle="SKU · 주문 · 창고별 재고 예약을 모니터링하고 관리합니다."
      />

      <div className="px-4 pt-4">
        <div className="flex gap-1 border-b">
          {(['sku', 'order', 'summary'] as SearchMode[]).map((m) => (
            <button
              key={m}
              className={`px-4 py-2 text-sm font-medium transition-colors border-b-2 -mb-px ${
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
                  : '창고 요약'}
            </button>
          ))}
        </div>

        <div className="mt-4">
          {mode === 'summary' && (
            <div className="flex items-end gap-3 mb-4">
              <div className="space-y-1">
                <Label className="text-xs">창고 ID</Label>
                <Input
                  value={summaryWarehouseId}
                  onChange={(e) => setSummaryWarehouseId(e.target.value)}
                  placeholder="창고 ID 입력"
                  className="w-64"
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
      {mode === 'summary' && (
        <ReservationSummaryTable
          data={summaryData}
          isLoading={isSummaryLoading}
        />
      )}
    </Container>
  );
}
