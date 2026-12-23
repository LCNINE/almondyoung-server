'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import ProductsDetailTemplate from '../../products-detail/template';
import { LeaveDialog } from '../components/leave-dialog';
import { loadEditor } from '../lib/load-editor';
import { hasSeed, takeSeed } from '../lib/seed-store';
import { useLeaveGuard } from '../lib/use-leave-guard';
import { ProductEditor } from './index';

type Props = { masterId: string; versionId: string };

let openCount = 0;

function nextOpen(): number {
  openCount += 1;

  return openCount;
}

function UnopenedSeed({ versionId }: { versionId: string }) {
  const guard = useLeaveGuard(hasSeed(versionId), '/mall/products-list');

  return (
    <LeaveDialog
      guard={{
        ...guard,
        leave: () => {
          takeSeed(versionId);
          guard.leave();
        },
      }}
    />
  );
}

function VersionScreen({ masterId, versionId }: Props) {
  const [open, setOpen] = useState(nextOpen);
  const [isSeeded] = useState(() => hasSeed(versionId));
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['product-editor', masterId, versionId, open],
    queryFn: () => loadEditor(masterId, versionId),
    gcTime: 0,
    staleTime: Infinity,
  });

  if (isPending || (isError && isFetching)) {
    return (
      <div className="flex justify-center p-10">
        <Spinner />
        {isSeeded && <UnopenedSeed versionId={versionId} />}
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
        {isSeeded && <UnopenedSeed versionId={versionId} />}
      </div>
    );
  }

  if (!data) {
    return <ProductsDetailTemplate masterId={masterId} versionId={versionId} />;
  }

  return (
    <CardErrorBoundary>
      <ProductEditor
        key={open}
        loaded={data}
        onReload={() => setOpen(nextOpen())}
      />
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
