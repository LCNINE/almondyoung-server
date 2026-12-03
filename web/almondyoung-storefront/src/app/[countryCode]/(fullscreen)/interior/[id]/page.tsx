import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { InteriorTourViewer } from "@/domains/interior/components/interior-tour-viewer"
import { findInteriorTour } from "@/domains/interior/tours"

interface PageProps {
  params: Promise<{ countryCode: string; id: string }>
}

export async function generateMetadata({
  params,
}: PageProps): Promise<Metadata> {
  const { countryCode, id } = await params
  const tour = findInteriorTour(id)
  const t = await getTranslations("interior")

  if (!tour) return { title: t("title") }

  return {
    title: `${tour.name} | ${t("title")}`,
    alternates: { canonical: `/${countryCode}/interior/${tour.id}` },
    openGraph: { title: tour.name, images: [tour.imageUrl] },
  }
}

export default async function InteriorTourPage({ params }: PageProps) {
  const { id } = await params
  const tour = findInteriorTour(id)

  if (!tour) notFound()

  const t = await getTranslations("interior")

  return <InteriorTourViewer tour={tour} typeLabel={t(`types.${tour.type}`)} />
}
