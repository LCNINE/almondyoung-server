import { getTranslations } from "next-intl/server"

export async function CsHeader() {
  const t = await getTranslations("cs.header")

  return (
    <div className="bg-[#f3f0ec] bg-right bg-no-repeat px-4 py-8 md:bg-[url(/images/cs/header-band.webp)] md:bg-[length:auto_150%] md:py-12">
      <div className="mx-auto flex max-w-[1280px] flex-col gap-2 md:flex-row md:items-end md:gap-6 md:px-8">
        <h1 className="text-[32px] leading-none font-extrabold tracking-tight text-neutral-900 md:text-5xl">
          {t("title")}
        </h1>
        <p className="text-lg leading-none font-light text-neutral-700 md:pb-1 md:text-2xl">
          {t("subtitle")}
        </p>
      </div>
    </div>
  )
}
