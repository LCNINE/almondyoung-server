import type { Metadata } from "next"
import { SidePreview } from "@/domains/almond-template/components/side-preview"
import { adminOriginOf } from "@/domains/almond-template/lib/publish-preview"
import { NOINDEX } from "@lib/seo"

export const metadata: Metadata = { robots: NOINDEX }

export default function AlmondTemplateBackPage() {
  return (
    <SidePreview
      adminOrigin={adminOriginOf({
        NEXT_PUBLIC_ADMIN_ORIGIN: process.env.NEXT_PUBLIC_ADMIN_ORIGIN,
        NEXT_PUBLIC_BACKEND_DOMAIN: process.env.NEXT_PUBLIC_BACKEND_DOMAIN,
      })}
    />
  )
}
