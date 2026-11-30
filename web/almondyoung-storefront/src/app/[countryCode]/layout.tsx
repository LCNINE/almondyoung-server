import { listRegions } from "@/lib/api/medusa/regions"
import { listActiveTimeSales } from "@/lib/api/medusa/time-sale"
import { TimeSaleProvider } from "@/components/providers/time-sale-provider"
import { PageTypeTracker } from "@/components/analytics/page-type-tracker"
import { MouseDragScroll } from "@/components/shared/mouse-drag-scroll"
import { packTimeSales } from "@/lib/utils/time-sale-context"
import { notFound } from "next/navigation"

// 등록된 국가코드가 아니면 404 (/llms.txt 등이 홈으로 렌더되는 걸 막는다)
export default async function CountryCodeLayout(props: {
  children: React.ReactNode
  params: Promise<{ countryCode: string }>
}) {
  const { countryCode } = await props.params

  // 조회 실패는 통과 — Medusa 장애로 전 페이지가 404 되면 안 된다
  const [regions, timeSales] = await Promise.all([
    listRegions().catch(() => null),
    listActiveTimeSales(),
  ])
  const isKnown =
    regions === null ||
    regions.some((region) =>
      region.countries?.some((country) => country.iso_2 === countryCode)
    )

  if (!isKnown) {
    notFound()
  }

  return (
    <TimeSaleProvider sales={packTimeSales(timeSales)}>
      <PageTypeTracker />
      <MouseDragScroll />
      {props.children}
    </TimeSaleProvider>
  )
}
