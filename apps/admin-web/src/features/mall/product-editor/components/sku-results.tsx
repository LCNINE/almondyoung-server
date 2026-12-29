'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { useSkuList } from '@/lib/services/inventory';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { skuSearchIgnored } from '../../../inventory/skus/lib/sku-search';
import { SkuSearchUnsupported, explainSkuError } from '../lib/find-skus';

const SHOWN = 20;

export function describeStock({
  stockType,
  currentStock,
}: SkuResponseDto): string {
  if (stockType === 'infinite') {
    return '수량을 세지 않아요';
  }

  if (stockType === 'drop_shipped') {
    return '입점사가 보내요';
  }

  return typeof currentStock === 'number'
    ? `지금 ${currentStock.toLocaleString('ko-KR')}개`
    : '';
}

export function SkuLine({ sku }: { sku: SkuResponseDto }) {
  return (
    <>
      <span className="min-w-0 flex-1 break-words">
        {sku.name}
        <span className="block text-xs font-normal text-gray-500">
          {sku.code}
        </span>
      </span>
      <span className="shrink-0 text-xs font-normal text-gray-500">
        {describeStock(sku)}
      </span>
    </>
  );
}

export function useSkuResults(
  q: string,
  query: Parameters<typeof useSkuList>[0] = {},
  options?: Parameters<typeof useSkuList>[1]
) {
  const { data, error, isFetching, refetch } = useSkuList(
    { ...(q && { q }), ...query, limit: SHOWN, offset: 0 },
    options
  );
  const problem =
    error ?? (skuSearchIgnored(q, data) ? new SkuSearchUnsupported() : null);

  return { q, data, problem, isFetching, refetch };
}

export function SkuResults({
  results: { q, data, problem, isFetching, refetch },
  emptyText = '아직 재고가 없어요.',
  emptyAction,
  children,
}: {
  results: ReturnType<typeof useSkuResults>;
  emptyText?: string;
  emptyAction?: ReactNode;
  children: (skus: SkuResponseDto[], total: number) => ReactNode;
}) {
  if (problem) {
    return (
      <div role="alert" className="flex flex-col items-start gap-2 p-3 text-sm">
        <p className="text-destructive">{explainSkuError(problem)}</p>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          다시 찾기
        </Button>
      </div>
    );
  }

  if (!data) {
    return (
      <p role="status" className="p-3 text-sm text-gray-500">
        재고를 찾고 있어요.
      </p>
    );
  }

  if (data.items.length === 0) {
    return (
      <div className="flex flex-col items-start gap-2 p-3">
        <p role="status" className="text-sm text-gray-500">
          {q ? '맞는 재고가 없어요. 이름을 짧게 써 보세요.' : emptyText}
        </p>
        {q && emptyAction}
      </div>
    );
  }

  return (
    <>
      {children(data.items, data.total)}
      {data.total > data.items.length && (
        <p className="px-3 pb-2 text-xs text-gray-500">
          {data.total.toLocaleString('ko-KR')}개 중 {data.items.length}개만
          보여요.{' '}
          {q ? '이름을 더 써 주세요.' : '이름을 쓰면 더 찾을 수 있어요.'}
        </p>
      )}
    </>
  );
}
