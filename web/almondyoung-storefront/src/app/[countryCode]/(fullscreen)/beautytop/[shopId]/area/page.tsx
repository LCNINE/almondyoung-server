import { AreaStep } from "@/domains/beautytop/flow/screens/area-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopAreaStepPage({ params }: PageProps) {
  const { shopId } = await params

  return <AreaStep shopId={Number(shopId)} />
}
