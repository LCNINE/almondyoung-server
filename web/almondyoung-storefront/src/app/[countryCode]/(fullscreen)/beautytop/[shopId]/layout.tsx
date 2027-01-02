import type { Metadata } from "next"
import { notFound } from "next/navigation"
import { getTranslations } from "next-intl/server"
import { Suspense, type ReactNode } from "react"
import { ShopAccess } from "@/domains/beautytop/flow/screens/shop-access"
import { getBeautyTopAccess } from "@/lib/beautytop/access"
import { NOINDEX } from "@/lib/seo"

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("beautytopFlow.common")

  return { title: t("title"), robots: NOINDEX }
}

interface LayoutProps {
  params: Promise<{ shopId: string }>
  children: ReactNode
}

export default async function BeautyTopShopLayout({
  params,
  children,
}: LayoutProps) {
  const { shopId } = await params
  if (!/^\d{1,10}$/.test(shopId) || Number(shopId) <= 0) notFound()

  const access = await getBeautyTopAccess()

  return (
    <Suspense>
      <ShopAccess access={access} shopId={Number(shopId)}>
        {children}
      </ShopAccess>
    </Suspense>
  )
}
