'use client';

import { useEffect, useState } from 'react';
import { useSearchParams } from 'next/navigation';
import { useQuery } from '@tanstack/react-query';
import { CardErrorBoundary } from '@/components/admin-ui-experimental/common/card-error-boundary';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { useForgetProduct } from '@/lib/services/products/mutations';
import ProductsDetailTemplate from '../../products-detail/template';
import { LeaveDialog } from '../components/leave-dialog';
import { useEditLock } from '../lib/edit-lock';
import { loadEditor } from '../lib/load-editor';
import { readSeed, takeSeed } from '../lib/seed-store';
import { useLeaveGuard } from '../lib/use-leave-guard';
import {
  isGuardedEntry,
  showVersion,
  toVersionPath,
} from '../lib/version-address';
import { ProductEditor } from './index';

type Place = { target: string | null; shown: string | null; open: number };

type Props = {
  masterId: string;
  place: Place;
  onReopen: (versionId: string | null) => void;
  onDraft: (versionId: string) => void;
};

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

function VersionScreen({ masterId, place, onReopen, onDraft }: Props) {
  const { target, open } = place;
  const versionId = target ?? '';
  const [isSeeded] = useState(() => readSeed(versionId) !== null);
  const [isOldScreen, setIsOldScreen] = useState(false);
  const forgetProduct = useForgetProduct();
  const lock = useEditLock(masterId, !isOldScreen);
  const { data, isPending, isError, isFetching, refetch } = useQuery({
    queryKey: ['product-editor', masterId, target, open],
    queryFn: async () => {
      const loaded = await loadEditor(masterId, target);

      if (loaded === null) {
        forgetProduct(masterId, versionId);
      }

      return loaded;
    },
    enabled: lock !== 'waiting',
    gcTime: 0,
    staleTime: Infinity,
  });

  if (data === null && !isOldScreen) {
    setIsOldScreen(true);
  }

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
    return <ProductsDetailTemplate masterId={masterId} versionId={target} />;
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
        loaded={data}
        isOpenElsewhere={lock === 'taken'}
        onReopen={onReopen}
        onDraft={onDraft}
      />
    </CardErrorBoundary>
  );
}

function openAt(versionId: string | null): Place {
  return { target: versionId, shown: versionId, open: nextOpen() };
}

function MasterScreen({ masterId }: { masterId: string }) {
  const address = useSearchParams().get('versionId');
  const [place, setPlace] = useState(() => openAt(address));
  const { shown } = place;

  useEffect(() => {
    const { pathname, search } = window.location;
    const current = new URLSearchParams(search).get('versionId');

    if (pathname !== toVersionPath(masterId, null) || current === shown) {
      return;
    }

    if (isGuardedEntry()) {
      showVersion(masterId, shown);
    } else {
      setPlace(openAt(current));
    }
  }, [address, masterId, shown]);

  return (
    <VersionScreen
      key={place.open}
      masterId={masterId}
      place={place}
      onReopen={(versionId) => {
        showVersion(masterId, versionId);
        setPlace(openAt(versionId));
      }}
      onDraft={(versionId) => {
        showVersion(masterId, versionId);
        setPlace((current) => ({ ...current, shown: versionId }));
      }}
    />
  );
}

export function ProductScreen({ masterId }: { masterId: string }) {
  return <MasterScreen key={masterId} masterId={masterId} />;
}
