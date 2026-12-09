"use client"

import {
  Accordion,
  AccordionContent,
  AccordionItem,
  AccordionTrigger,
} from "@/components/ui/accordion"
import { useTranslations } from "next-intl"

const FAQ_IDS = ["1", "2", "3", "4", "5", "6", "7", "8"] as const

export function Faq() {
  const t = useTranslations("cs.faq")
  return (
    <div className="px-4 py-8 md:px-0">
      <h2 className="mb-4 text-lg font-bold">{t("title")}</h2>
      <Accordion type="single" collapsible className="w-full">
        {FAQ_IDS.map((id) => (
          <AccordionItem key={id} value={id}>
            <AccordionTrigger className="py-5 text-left hover:no-underline">
              <div className="flex items-start gap-4">
                <span className="text-muted-foreground w-20 shrink-0 text-sm font-normal">
                  {t(`items.${id}.category` as `items.1.category`)}
                </span>
                <span className="text-[15px] font-medium">
                  {t(`items.${id}.question` as `items.1.question`)}
                </span>
              </div>
            </AccordionTrigger>
            <AccordionContent>
              <p className="pb-2 pl-24 text-sm leading-relaxed text-neutral-600">
                {t(`items.${id}.answer` as `items.1.answer`)}
              </p>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </div>
  )
}
