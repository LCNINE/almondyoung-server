import { ResultStep } from "@/domains/beautytop/flow/screens/result-step"

interface PageProps {
  params: Promise<{ shopId: string }>
  searchParams: Promise<{ name?: string | string[] }>
}

export default async function BeautyTopResultPage({
  params,
  searchParams,
}: PageProps) {
  const [{ shopId }, { name }] = await Promise.all([params, searchParams])

  return (
    <ResultStep
      shopId={Number(shopId)}
      name={typeof name === "string" ? name : null}
    />
  )
}
