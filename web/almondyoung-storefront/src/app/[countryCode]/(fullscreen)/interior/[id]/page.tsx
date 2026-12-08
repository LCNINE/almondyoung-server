import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { InteriorTourViewer } from "@/domains/interior/components/interior-tour-viewer"
import { toInteriorTour } from "@/domains/interior/tours"
import { getPublicInteriorTour } from "@/lib/api/pim/interior-tours"

interface PageProps {
  params: Promise<{ countryCode: string; id: string }>
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { countryCode, id } = await params
  const [dto, t] = await Promise.all([
    getPublicInteriorTour(id),
    getTranslations("interior"),
  ])

  if (!dto) return { title: t("title") }

  const tour = toInteriorTour(dto)

  return {
    title: `${tour.name} | ${t("title")}`,
    alternates: { canonical: `/${countryCode}/interior/${tour.id}` },
    openGraph: { title: tour.name, images: tour.photoUrls.slice(0, 1) },
  }
}

export default async function InteriorTourPage({ params }: PageProps) {
  const { id } = await params
  const dto = await getPublicInteriorTour(id)

  if (!dto) notFound()

  const tour = toInteriorTour(dto)

  return <InteriorTourViewer key={tour.id} tour={tour} />
}
