import { RankStep } from "@/domains/beautytop/flow/screens/rank-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopRankPage({ params }: PageProps) {
  const { shopId } = await params

  return <RankStep shopId={Number(shopId)} />
}
