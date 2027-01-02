import { PriceStep } from "@/domains/beautytop/flow/screens/price-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopPricePage({ params }: PageProps) {
  const { shopId } = await params

  return <PriceStep shopId={Number(shopId)} />
}
