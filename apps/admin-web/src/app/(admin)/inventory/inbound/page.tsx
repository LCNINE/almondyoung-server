import { Suspense } from 'react';
import { redirect } from 'next/navigation';
import RouteGuard from '@/components/layout/route-guard';
import { historyRedirect } from '@/features/inventory/inbound/lib/history-redirect';
import InboundTemplate from '@/features/inventory/inbound/template';

type Props = {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
};

export default async function InventoryInboundPage({ searchParams }: Props) {
  const target = historyRedirect(await searchParams);

  if (target) redirect(target);

  return (
    <RouteGuard screen="/inventory/inbound">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <Suspense>
          <InboundTemplate />
        </Suspense>
      </div>
    </RouteGuard>
  );
}
