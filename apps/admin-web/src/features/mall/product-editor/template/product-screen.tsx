'use client';

import { useQuery } from '@tanstack/react-query';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import ProductsDetailTemplate from '../../products-detail/template';
import { loadEditor } from '../lib/load-editor';
import { ProductEditor } from './index';

type Props = { masterId: string; versionId: string };

function VersionScreen({ masterId, versionId }: Props) {
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['product-editor', masterId, versionId],
    queryFn: () => loadEditor(masterId, versionId),
    gcTime: 0,
    staleTime: Infinity,
  });

  if (isPending || (isError && isFetching)) {
    return (
      <div className="flex justify-center p-10">
        <Spinner />
      </div>
    );
  }

  if (isError) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-sm">
        <p>상품을 불러오지 못했어요.</p>
        <Button variant="outline" onClick={() => void refetch()}>
          다시 시도
        </Button>
      </div>
    );
  }

  if (!data) {
    return <ProductsDetailTemplate masterId={masterId} versionId={versionId} />;
  }

  return (
    <CardErrorBoundary>
      <ProductEditor loaded={data} />
    </CardErrorBoundary>
  );
}

export function ProductScreen({
  masterId,
  versionId,
}: {
  masterId: string;
  versionId: string | null;
}) {
  if (!versionId) {
    return <ProductsDetailTemplate masterId={masterId} versionId={null} />;
  }

  return (
    <VersionScreen
      key={`${masterId}/${versionId}`}
      masterId={masterId}
      versionId={versionId}
    />
  );
}
