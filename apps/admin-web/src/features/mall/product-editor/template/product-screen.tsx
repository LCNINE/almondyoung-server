'use client';

import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import ProductsDetailTemplate from '../../products-detail/template';
import { LeaveDialog } from '../components/leave-dialog';
import { loadEditor } from '../lib/load-editor';
import { readSeed, takeSeed } from '../lib/seed-store';
import { useLeaveGuard } from '../lib/use-leave-guard';
import { ProductEditor } from './index';

type Props = { masterId: string; versionId: string };

let openCount = 0;

function nextOpen(): number {
  openCount += 1;

  return openCount;
}

function UnopenedSeed({ versionId }: { versionId: string }) {
  const guard = useLeaveGuard(
    readSeed(versionId) !== null,
    '/mall/products-list'
  );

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
  const [isSeeded] = useState(() => readSeed(versionId) !== null);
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

  if (!data.matchings && readSeed(versionId)?.skus.length) {
    return (
      <div className="flex flex-col items-center gap-3 p-10 text-center text-sm">
        <div role="alert">
          <p>재고 연결을 볼 권한이 없어서 고른 재고를 연결하지 못했어요.</p>
          <p>고른 재고는 그대로 있어요. 권한을 받은 뒤 다시 시도해 주세요.</p>
        </div>
        <Button
          variant="outline"
          disabled={isFetching}
          onClick={() => void refetch()}
        >
          다시 시도
        </Button>
        <UnopenedSeed versionId={versionId} />
      </div>
    );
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
