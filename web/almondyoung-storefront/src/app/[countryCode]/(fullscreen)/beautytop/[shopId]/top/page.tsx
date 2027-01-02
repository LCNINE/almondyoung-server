import { TopStep } from "@/domains/beautytop/flow/screens/top-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopTopPage({ params }: PageProps) {
  const { shopId } = await params

  return <TopStep shopId={Number(shopId)} />
}
