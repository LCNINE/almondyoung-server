"use client"

import { useTranslations } from "next-intl"
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
} from "@/components/ui/dialog"
import type { ConfirmState } from "../hooks/use-confirm"

// 편집기 화면(z-10000) 위에 뜨도록 겹침 순서를 올린다
export function ConfirmDialog({ state }: { state: ConfirmState }) {
  const t = useTranslations("almondEditor.confirm")
  const { message, answer } = state

  return (
    <Dialog
      open={message !== null}
      onOpenChange={(open) => {
        if (!open) answer(false)
      }}
    >
      <DialogPortal>
        <DialogOverlay className="z-[10010]" />
      </DialogPortal>
      <DialogContent
        showCloseButton={false}
        className="z-[10011] max-w-sm gap-5"
      >
        <DialogTitle className="sr-only">{t("title")}</DialogTitle>
        <DialogDescription className="text-foreground text-base leading-relaxed whitespace-pre-line">
          {message}
        </DialogDescription>
        <DialogFooter className="flex-row justify-end gap-2">
          <button
            type="button"
            onClick={() => answer(false)}
            className="min-h-11 rounded-md border bg-white px-5 text-sm font-semibold"
          >
            {t("cancel")}
          </button>
          <button
            type="button"
            onClick={() => answer(true)}
            className="min-h-11 rounded-md bg-[#20232A] px-5 text-sm font-semibold text-white"
          >
            {t("ok")}
          </button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
