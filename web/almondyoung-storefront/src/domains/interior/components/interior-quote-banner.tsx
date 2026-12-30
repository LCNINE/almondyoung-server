import Image from "next/image"
import { getTranslations } from "next-intl/server"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import type { InteriorTour } from "@/domains/interior/tours"

export async function InteriorQuoteBanner({ tour }: { tour: InteriorTour }) {
  const t = await getTranslations("interior.banner")

  return (
    // 베이지는 배너 사진에 맞춘 색이라 토큰에 없다
    <LocalizedClientLink
      href="/interior/quote"
      className="focus-visible:ring-ring mb-5 flex h-[172px] overflow-hidden rounded-xl bg-[#efe3d3] focus-visible:ring-2 focus-visible:outline-none md:mb-7 md:h-[200px]"
    >
      <span className="flex min-w-0 flex-1 flex-col items-start pt-5 pb-4 pl-4 break-keep md:justify-center md:py-0 md:pr-6 md:pl-10">
        <span className="text-[14px] leading-5 text-[#4d4338] md:text-[16px]">
          {t("ask")}
        </span>
        <span className="text-foreground text-[22px] leading-[30px] font-bold md:text-[26px] md:leading-[35px]">
          {t("name", { name: tour.contact?.name ?? "" })}
        </span>
        <span className="mt-1 text-[13px] leading-[18px] text-[#4d4338] md:hidden">
          {t("short")}
        </span>
        <span className="mt-1 hidden text-[14px] text-[#4d4338] md:block">
          {t("long")}
        </span>
        <span className="bg-primary mt-auto flex h-9 items-center rounded-lg px-4 text-[14px] font-bold text-white md:mt-4 md:h-10">
          {t("cta")}
        </span>
      </span>
      <span className="relative w-[168px] shrink-0 md:w-[52%]">
        {tour.photoUrls[0] && (
          <Image
            src={tour.photoUrls[0]}
            alt=""
            fill
            priority
            sizes="(min-width: 768px) 620px, 168px"
            className="object-cover"
          />
        )}
        <span className="absolute top-2 right-2 rounded bg-black/60 px-2 py-0.5 text-[11px] text-white md:top-3 md:right-3 md:text-[12px]">
          {t("ad")}
        </span>
      </span>
    </LocalizedClientLink>
  )
}
