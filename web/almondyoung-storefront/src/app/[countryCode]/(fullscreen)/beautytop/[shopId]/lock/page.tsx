import { LockStep } from "@/domains/beautytop/flow/screens/lock-step"

interface PageProps {
  params: Promise<{ shopId: string }>
}

export default async function BeautyTopLockPage({ params }: PageProps) {
  const { shopId } = await params

  return <LockStep shopId={Number(shopId)} />
}
