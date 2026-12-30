import type { Metadata } from "next"
import { redirect } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { InteriorQuoteForm } from "@/domains/interior/components/interior-quote-form"
import { toInteriorTour } from "@/domains/interior/tours"
import { ApiAuthError } from "@/lib/api/api-error"
import { listPublicInteriorTours } from "@/lib/api/pim/interior-tours"
import { getMyProfile } from "@/lib/api/users/profile"
import { formatPhone } from "@/domains/shop-trade/phone"
import { getCleanKoreanNumber } from "@/lib/utils/format-phone-number"
import { NOINDEX } from "@lib/seo"

interface PageProps {
  params: Promise<{ countryCode: string }>
  searchParams: Promise<{ tour?: string }>
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("interior.quote")

  return { title: t("title"), robots: NOINDEX }
}

export default async function InteriorQuotePage({
  params,
  searchParams,
}: PageProps) {
  const [{ countryCode }, { tour: pickedId }] = await Promise.all([
    params,
    searchParams,
  ])
  const [profile, dtos] = await Promise.all([
    getMyProfile().catch((error) => {
      if (error instanceof ApiAuthError) return "anonymous" as const
      throw error
    }),
    listPublicInteriorTours(),
  ])

  if (profile === "anonymous") {
    const back = `/${countryCode}/interior/quote${pickedId ? `?${new URLSearchParams({ tour: pickedId })}` : ""}`
    redirect(`/${countryCode}/login?redirect_to=${encodeURIComponent(back)}`)
  }

  const tours = dtos.map(toInteriorTour).filter((tour) => tour.acceptsQuotes)
  const picked = tours.find((tour) => tour.id === pickedId)
  const contactName = (picked ?? tours[0])?.contact?.name

  // 신청을 받을 업체가 없으면 받을 수 없는 폼을 보여 주지 않는다
  if (contactName === undefined) redirect(`/${countryCode}/interior`)

  // 보던 매장이 맨 앞, 그다음은 같은 업종이다
  const rank = (tour: (typeof tours)[number]) =>
    tour === picked ? 0 : tour.categoryId === picked?.categoryId ? 1 : 2
  const choices = [...tours]
    .sort((a, b) => rank(a) - rank(b))
    .map(({ id, name, photoUrls }) => ({ id, name, photoUrl: photoUrls[0] }))

  return (
    <InteriorQuoteForm
      tours={choices}
      pickedId={picked?.id}
      contactName={contactName}
      customer={{
        name: profile?.username ?? "",
        // 회원 정보에는 +82 표기가 섞여 있다
        phone: formatPhone(
          getCleanKoreanNumber(profile?.profile?.phoneNumber ?? "")
        ),
      }}
    />
  )
}
