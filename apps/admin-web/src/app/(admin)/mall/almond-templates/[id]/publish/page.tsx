import { Suspense } from 'react';
import RouteGuard from '@/components/layout/route-guard';
import { TemplatePublishPage } from '@/features/mall/almond-templates/publish-page/publish-page';

export default async function AlmondTemplatePublishPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;

  return (
    <RouteGuard screen="/mall/almond-templates/[id]/publish">
      <div className="flex w-full max-w-[1200px] flex-col gap-y-2 p-3">
        <Suspense>
          <TemplatePublishPage id={id} />
        </Suspense>
      </div>
    </RouteGuard>
  );
}
