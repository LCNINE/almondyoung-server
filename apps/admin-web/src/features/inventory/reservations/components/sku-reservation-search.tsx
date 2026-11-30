'use client';

import { useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { skusClient } from '@/lib/api/domains/inventory/skus.client';
import { parseServerError } from '@/lib/api/server-error';
import { useReservationsBySku } from '@/lib/services/inventory';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { ReservationsTable } from './reservations-table';

const CANDIDATE_LIMIT = 10;

type SubmittedSearch = {
  q: string;
  sequence: number;
};

export function SkuReservationSearch() {
  const [input, setInput] = useState('');
  const [warehouseId, setWarehouseId] = useState('');
  const [submittedSearch, setSubmittedSearch] =
    useState<SubmittedSearch | null>(null);
  const [selectedSku, setSelectedSku] = useState<SkuResponseDto | null>(null);
  const [selectedWarehouseId, setSelectedWarehouseId] = useState('');
  const [warehouseChanged, setWarehouseChanged] = useState(false);
  const searchSequence = useRef(0);

  const skuSearch = useQuery({
    queryKey: [
      'inventory',
      'reservation-sku-candidates',
      submittedSearch?.q,
      submittedSearch?.sequence,
    ],
    queryFn: () =>
      skusClient.searchAdvanced({
        q: submittedSearch!.q,
        limit: CANDIDATE_LIMIT,
        offset: 0,
      }),
    enabled: submittedSearch !== null,
    retry: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });

  const reservationSearch = useReservationsBySku(
    selectedSku?.id ?? '',
    selectedWarehouseId || undefined
  );
  const searchIgnored =
    submittedSearch && skuSearch.data?.q !== submittedSearch.q;
  const candidates =
    submittedSearch &&
    skuSearch.isSuccess &&
    !skuSearch.isFetching &&
    !searchIgnored
      ? skuSearch.data.items
      : [];

  const clearSelection = () => {
    setSelectedSku(null);
    setSelectedWarehouseId('');
  };

  const handleInputChange = (value: string) => {
    setInput(value);
    setSubmittedSearch(null);
    setWarehouseChanged(false);
    clearSelection();
  };

  const handleWarehouseChange = (value: string) => {
    setWarehouseId(value);
    setWarehouseChanged((previous) => previous || selectedSku !== null);
    clearSelection();
  };

  const handleSkuSearch = () => {
    const q = input.trim();

    clearSelection();
    setWarehouseChanged(false);
    setSubmittedSearch(q ? { q, sequence: ++searchSequence.current } : null);
  };

  const handleSkuSelect = (sku: SkuResponseDto) => {
    setSelectedSku(sku);
    setSelectedWarehouseId(warehouseId.trim());
    setWarehouseChanged(false);
  };

  let searchMessage: string | null = null;

  if (!submittedSearch) {
    searchMessage =
      '상품명 일부 또는 SKU 코드·바코드 전체를 입력하고 검색해 주세요.';
  } else if (skuSearch.isFetching) {
    searchMessage = '상품을 찾고 있습니다.';
  } else if (skuSearch.isError) {
    searchMessage = parseServerError(skuSearch.error).denied
      ? '상품 조회 권한이 없습니다. 관리자에게 재고 조회 권한을 확인해 달라고 요청해 주세요.'
      : '상품 검색에 실패했습니다. 잠시 후 다시 검색해 주세요.';
  } else if (searchIgnored) {
    searchMessage =
      '서버가 이 상품 검색을 지원하지 않아 결과를 표시하지 않았습니다.';
  } else if (skuSearch.isSuccess && candidates.length === 0) {
    searchMessage =
      '찾은 상품이 없습니다. 상품명 일부 또는 SKU 코드·바코드 전체를 확인해 주세요.';
  }

  let reservationMessage: string | null = null;

  if (selectedSku && reservationSearch.isFetching) {
    reservationMessage = '선택한 상품의 예약을 조회하고 있습니다.';
  } else if (selectedSku && reservationSearch.isError) {
    reservationMessage = parseServerError(reservationSearch.error).denied
      ? '선택한 상품의 예약 조회 권한이 없습니다.'
      : '선택한 상품의 예약 조회에 실패했습니다. 다시 조회해 주세요.';
  } else if (
    selectedSku &&
    reservationSearch.isSuccess &&
    reservationSearch.data.length === 0
  ) {
    reservationMessage = '선택한 상품과 창고 조건에 해당하는 예약이 없습니다.';
  }

  return (
    <div>
      <div className="mb-4 flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="reservation-sku-query" className="text-xs">
            상품명·SKU 코드·바코드
          </Label>
          <Input
            id="reservation-sku-query"
            value={input}
            onChange={(event) => handleInputChange(event.target.value)}
            placeholder="상품명 일부 또는 코드·바코드 전체"
            maxLength={200}
            className="w-72"
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.nativeEvent.isComposing)
                handleSkuSearch();
            }}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="reservation-sku-warehouse" className="text-xs">
            창고 ID (선택)
          </Label>
          <Input
            id="reservation-sku-warehouse"
            value={warehouseId}
            onChange={(event) => handleWarehouseChange(event.target.value)}
            placeholder="창고 ID 입력"
            className="w-48"
          />
        </div>
        <Button
          size="sm"
          onClick={handleSkuSearch}
          disabled={skuSearch.isFetching}
        >
          상품 검색
        </Button>
      </div>

      {searchMessage ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {searchMessage}
        </p>
      ) : null}

      {warehouseChanged ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          창고 조건이 바뀌어 이전 예약 결과를 숨겼습니다. 예약을 보려면 상품을
          다시 선택해 주세요.
        </p>
      ) : null}

      {candidates.length > 0 ? (
        <div className="mb-4 space-y-2">
          <p className="text-sm text-muted-foreground">
            예약을 볼 상품을 선택해 주세요.
          </p>
          <ul className="space-y-2" aria-label="상품 검색 결과">
            {candidates.map((sku) => (
              <li key={sku.id}>
                <Button
                  type="button"
                  variant={selectedSku?.id === sku.id ? 'secondary' : 'outline'}
                  onClick={() => handleSkuSelect(sku)}
                  aria-pressed={selectedSku?.id === sku.id}
                  className="h-auto max-w-full whitespace-normal text-left"
                >
                  {sku.name} ({sku.code})
                </Button>
              </li>
            ))}
          </ul>
          {skuSearch.data && skuSearch.data.total > CANDIDATE_LIMIT ? (
            <p role="status" className="text-sm text-muted-foreground">
              결과가 {CANDIDATE_LIMIT}개보다 많습니다. 검색어를 더 좁혀 다시
              검색해 주세요.
            </p>
          ) : null}
        </div>
      ) : null}

      {reservationMessage ? (
        <p role="status" className="mb-3 text-sm text-muted-foreground">
          {reservationMessage}
        </p>
      ) : null}

      {selectedSku &&
      reservationSearch.isError &&
      !reservationSearch.isFetching ? (
        <Button
          type="button"
          size="sm"
          variant="outline"
          onClick={() => {
            void reservationSearch.refetch();
          }}
        >
          예약 다시 조회
        </Button>
      ) : null}

      {selectedSku &&
      reservationSearch.isSuccess &&
      reservationSearch.data.length > 0 ? (
        <ReservationsTable data={reservationSearch.data} isLoading={false} />
      ) : null}
    </div>
  );
}
