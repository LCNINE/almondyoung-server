'use client';

import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import type { SkuResponseDto } from '@/lib/types/dto/inventory';
import { explainSkuError } from '../lib/find-skus';
import { useProductSkus } from '../lib/use-product-skus';

export function StockLookup({
  productName,
  children,
}: {
  productName: string;
  children: (skus: SkuResponseDto[], stale: boolean) => ReactNode;
}) {
  const { data, error, isFetching, refetch } = useProductSkus(productName);

  if (!productName.trim()) {
    return <p className="text-sm">상품명을 먼저 써 주세요.</p>;
  }

  const problem = error && (
    <div role="alert" className="flex flex-col items-start gap-3 text-sm">
      <p className="text-destructive">{explainSkuError(error)}</p>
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

  if (data) {
    return (
      <>
        {children(data, Boolean(error))}
        {problem}
      </>
    );
  }

  if (problem && !isFetching) {
    return problem;
  }

  return (
    <div role="status" className="flex items-center gap-2 text-sm">
      <Spinner size="sm" />
      재고를 찾고 있어요.
    </div>
  );
}
