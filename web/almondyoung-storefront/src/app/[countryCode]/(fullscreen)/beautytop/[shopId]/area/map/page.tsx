import { AreaMapStep } from "@/domains/beautytop/flow/screens/area-map-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopAreaMapStepPage({ params }: PageProps) {
  const { shopId } = await params

  return <AreaMapStep shopId={Number(shopId)} />
}
