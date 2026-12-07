import { Suspense } from 'react';
import RouteGuard from '@/components/layout/route-guard';
import InteriorToursTemplate from '@/features/mall/interior-tours/template';

export default function InteriorToursPage() {
  return (
    <RouteGuard screen="/mall/interior-tours">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <Suspense>
          <InteriorToursTemplate />
        </Suspense>
      </div>
    </RouteGuard>
  );
}
