import RouteGuard from '@/components/layout/route-guard';
import { ProductScreen } from '@/features/mall/product-editor/template/product-screen';

export default async function ProductsDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ masterId: string }>;
  searchParams: Promise<{ versionId?: string }>;
}) {
  const { masterId } = await params;
  const { versionId } = await searchParams;
  return (
    <RouteGuard screen="/mall/products-list/[masterId]">
      <div className="flex w-full max-w-[1600px] flex-col gap-y-2 p-3">
        <ProductScreen masterId={masterId} versionId={versionId ?? null} />
      </div>
    </RouteGuard>
  );
}
