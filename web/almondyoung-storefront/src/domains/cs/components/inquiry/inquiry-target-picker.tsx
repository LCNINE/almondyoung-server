"use client"

import { useEffect, useState, useTransition, type ReactNode } from "react"
import Image from "next/image"
import { useParams } from "next/navigation"
import { useTranslations } from "next-intl"
import { Check, ChevronLeft, ChevronRight, Package, Search, X } from "lucide-react"
import { CustomButton } from "@/components/shared/custom-buttons"
import {
  Dialog,
  DialogContent,
  DialogTitle,
} from "@/components/ui/dialog"
import { Drawer, DrawerContent, DrawerTitle } from "@/components/ui/drawer"
import { useMediaQuery } from "@/hooks/use-media-query"
import { cn } from "@/lib/utils"
import { DATE_FORMATS, formatDate } from "@/lib/utils/format-date"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import {
  listInquiryOrders,
  searchInquiryProducts,
} from "../../actions/inquiry-target-data"
import type {
  InquiryOrder,
  InquiryProduct,
  InquiryTarget,
} from "../../types/inquiry-target"

type Step = "orders" | "items" | "products"

interface InquiryTargetPickerProps {
  mode: "order" | "product"
  required: boolean
  needsItems: boolean
  allowNoOrder: boolean
  target: InquiryTarget | null
  onChange: (target: InquiryTarget) => void
  error?: string
  disabled?: boolean
}

function Thumb({ src, size = 44 }: { src: string | null; size?: number }) {
  return (
    <span
      className="bg-secondary relative flex shrink-0 items-center justify-center overflow-hidden rounded-md"
      style={{ width: size, height: size }}
    >
      {src ? (
        <Image
          src={getThumbnailUrl(src)}
          alt=""
          fill
          sizes={`${size}px`}
          className="object-cover"
        />
      ) : (
        <Package className="text-muted-foreground h-5 w-5" aria-hidden />
      )}
    </span>
  )
}

function CheckBox({ checked }: { checked: boolean }) {
  return (
    <span
      className={cn(
        "flex h-5 w-5 shrink-0 items-center justify-center rounded border",
        checked ? "border-foreground bg-foreground" : "border-[#b0b3ba] bg-white"
      )}
    >
      {checked && <Check className="h-3.5 w-3.5 text-white" strokeWidth={3} />}
    </span>
  )
}

function Sheet({
  open,
  onOpenChange,
  title,
  children,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  title: string
  children: ReactNode
}) {
  const isDesktop = useMediaQuery("(min-width: 768px)")

  if (isDesktop) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          showCloseButton={false}
          className="flex max-h-[80vh] flex-col gap-0 p-0 sm:max-w-[480px]"
        >
          <DialogTitle className="sr-only">{title}</DialogTitle>
          {children}
        </DialogContent>
      </Dialog>
    )
  }

  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <DrawerContent className="flex max-h-[85vh] flex-col">
        <DrawerTitle className="sr-only">{title}</DrawerTitle>
        {children}
      </DrawerContent>
    </Drawer>
  )
}

export function InquiryTargetPicker({
  mode,
  required,
  needsItems,
  allowNoOrder,
  target,
  onChange,
  error,
  disabled = false,
}: InquiryTargetPickerProps) {
  const t = useTranslations("cs.inquiry.target")
  const tForm = useTranslations("cs.inquiry.form")
  const { countryCode } = useParams<{ countryCode: string }>()
  const [step, setStep] = useState<Step | null>(null)
  const [orders, setOrders] = useState<InquiryOrder[] | null>(null)
  const [hasMore, setHasMore] = useState(false)
  const [loadFailed, setLoadFailed] = useState(false)
  const [draftOrder, setDraftOrder] = useState<InquiryOrder | null>(null)
  const [draftItems, setDraftItems] = useState<string[]>([])
  const [q, setQ] = useState("")
  const [searchResults, setSearchResults] = useState<InquiryProduct[] | null>(null)
  const [isLoading, startLoading] = useTransition()

  const loadOrders = (offset: number) =>
    startLoading(async () => {
      try {
        const page = await listInquiryOrders(offset)
        setOrders((prev) => (offset === 0 ? page.orders : [...(prev ?? []), ...page.orders]))
        setHasMore(page.hasMore)
        setLoadFailed(false)
      } catch {
        setLoadFailed(true)
      }
    })

  useEffect(() => {
    if (step && orders === null) loadOrders(0)
  }, [step, orders])

  useEffect(() => {
    const keyword = q.trim()

    if (step !== "products" || !keyword) {
      setSearchResults(null)

      return
    }

    const timer = setTimeout(() => {
      searchInquiryProducts(countryCode, keyword)
        .then(setSearchResults)
        .catch(() => setSearchResults([]))
    }, 300)

    return () => clearTimeout(timer)
  }, [q, step, countryCode])

  const close = () => {
    setStep(null)
    setQ("")
  }

  const openItems = (order: InquiryOrder, preset: string[]) => {
    setDraftOrder(order)
    setDraftItems(preset)
    setStep("items")
  }

  const open = () => {
    if (mode === "product") return setStep("products")

    if (target?.kind === "order" && needsItems && target.order.items.length > 1) {
      return openItems(target.order, target.lineItemIds)
    }

    setStep("orders")
  }

  const pickOrder = (order: InquiryOrder) => {
    if (!needsItems) {
      onChange({ kind: "order", order, lineItemIds: [] })

      return close()
    }

    if (order.items.length === 1) {
      onChange({ kind: "order", order, lineItemIds: [order.items[0].id] })

      return close()
    }

    const preset =
      target?.kind === "order" && target.order.id === order.id ? target.lineItemIds : []
    openItems(order, preset)
  }

  const confirmItems = () => {
    if (!draftOrder || draftItems.length === 0) return

    onChange({ kind: "order", order: draftOrder, lineItemIds: draftItems })
    close()
  }

  const pickProduct = (product: InquiryProduct) => {
    onChange({ kind: "product", product })
    close()
  }

  const orderMeta = (order: InquiryOrder) =>
    t("orderMeta", {
      date: formatDate(order.createdAt, DATE_FORMATS.KO_DOT),
      displayId: order.displayId,
    })

  const summarize = (titles: string[]) =>
    titles.length > 1
      ? t("itemsMore", { name: titles[0], count: titles.length - 1 })
      : (titles[0] ?? "")

  const recentProducts: InquiryProduct[] = []
  const seen = new Set<string>()
  for (const order of orders ?? []) {
    for (const item of order.items) {
      if (!item.pimMasterId || seen.has(item.pimMasterId)) continue

      seen.add(item.pimMasterId)
      recentProducts.push({
        pimMasterId: item.pimMasterId,
        title: item.title,
        thumbnail: item.thumbnail,
      })
    }
  }
  const productList = searchResults ?? recentProducts

  let picked: { meta: string; name: string; thumbnail: string | null; prompt: boolean } | null =
    null
  if (target?.kind === "noOrder") {
    picked = { meta: "", name: t("noOrder"), thumbnail: null, prompt: false }
  } else if (target?.kind === "order") {
    const items = needsItems
      ? target.order.items.filter((item) => target.lineItemIds.includes(item.id))
      : target.order.items
    const all = needsItems && items.length > 1 && items.length === target.order.items.length
    picked = {
      meta: orderMeta(target.order),
      name:
        items.length === 0
          ? t("pickItemsPrompt")
          : all
            ? t("allItems", { count: items.length })
            : summarize(items.map((item) => item.title)),
      thumbnail: items[0]?.thumbnail ?? null,
      prompt: items.length === 0,
    }
  } else if (target?.kind === "product") {
    picked = {
      meta: "",
      name: target.product.title,
      thumbnail: target.product.thumbnail,
      prompt: false,
    }
  }

  const label =
    mode === "product"
      ? t("productLabel")
      : needsItems
        ? t("orderItemsLabel")
        : t("orderLabel")
  const triggerText =
    mode === "product"
      ? t("pickProduct")
      : needsItems
        ? t("pickOrderAndItems")
        : t("pickOrder")
  const sheetTitle =
    step === "orders" ? t("sheetOrders") : step === "items" ? t("sheetItems") : t("sheetProducts")
  const allDraftChecked =
    !!draftOrder && draftOrder.items.every((item) => draftItems.includes(item.id))

  return (
    <div className="flex flex-col gap-3">
      <p className="text-foreground text-sm font-bold">
        {label}
        <span className="text-muted-foreground ml-1.5 text-[13px] font-normal">
          {required ? t("required") : tForm("optional")}
        </span>
      </p>

      {picked ? (
        <div className="border-border flex items-center gap-3 rounded-lg border p-3">
          <Thumb src={picked.thumbnail} />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            {picked.meta && (
              <span className="text-muted-foreground text-xs">{picked.meta}</span>
            )}
            <span
              className={cn(
                "truncate text-sm",
                picked.prompt ? "font-medium text-[#33363c] underline" : "font-semibold"
              )}
            >
              {picked.name}
            </span>
          </div>
          <button
            type="button"
            onClick={open}
            disabled={disabled}
            className="border-border h-8 shrink-0 cursor-pointer rounded-lg border bg-white px-3 text-[13px] disabled:cursor-not-allowed disabled:opacity-50"
          >
            {t("change")}
          </button>
        </div>
      ) : (
        <button
          type="button"
          onClick={open}
          disabled={disabled}
          className={cn(
            "text-muted-foreground flex h-[52px] cursor-pointer items-center justify-between rounded-lg border bg-white px-4 text-sm disabled:cursor-not-allowed disabled:opacity-50",
            error ? "border-destructive" : "border-border"
          )}
        >
          <span>{triggerText}</span>
          <ChevronRight className="h-[18px] w-[18px]" aria-hidden />
        </button>
      )}

      {error && <p className="text-destructive text-xs">{error}</p>}

      <Sheet open={step !== null} onOpenChange={(next) => !next && close()} title={sheetTitle}>
        <div className="flex items-center gap-1 py-2 pr-2 pl-4">
          {step === "items" && (
            <button
              type="button"
              aria-label={t("back")}
              onClick={() => setStep("orders")}
              className="-ml-3 flex h-11 w-11 cursor-pointer items-center justify-center"
            >
              <ChevronLeft className="h-5 w-5" aria-hidden />
            </button>
          )}
          <p className="flex-1 text-[17px] font-bold">{sheetTitle}</p>
          <button
            type="button"
            aria-label={t("close")}
            onClick={close}
            className="flex h-11 w-11 cursor-pointer items-center justify-center"
          >
            <X className="h-5 w-5" aria-hidden />
          </button>
        </div>

        {step === "orders" && (
          <div className="flex min-h-0 flex-col overflow-y-auto px-4 pb-6">
            {orders?.map((order) => (
              <button
                key={order.id}
                type="button"
                onClick={() => pickOrder(order)}
                className="border-secondary flex cursor-pointer items-center gap-3 border-b py-3.5 text-left"
              >
                <Thumb src={order.items[0]?.thumbnail ?? null} size={48} />
                <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-muted-foreground text-xs">{orderMeta(order)}</span>
                  <span className="truncate text-sm font-semibold">
                    {summarize(order.items.map((item) => item.title))}
                  </span>
                </span>
                <ChevronRight className="text-muted-foreground h-[18px] w-[18px] shrink-0" aria-hidden />
              </button>
            ))}

            {allowNoOrder && (
              <button
                type="button"
                onClick={() => {
                  onChange({ kind: "noOrder" })
                  close()
                }}
                className="border-secondary cursor-pointer border-b py-4 text-left text-sm"
              >
                {t("noOrder")}
              </button>
            )}

            {orders?.length === 0 && (
              <p className="text-muted-foreground py-8 text-center text-[13px]">{t("noOrders")}</p>
            )}

            {loadFailed && (
              <button
                type="button"
                onClick={() => loadOrders(orders?.length ?? 0)}
                className="text-muted-foreground py-6 text-center text-[13px] underline"
              >
                {t("loadFail")}
              </button>
            )}

            {(orders === null || isLoading) && !loadFailed && (
              <p className="text-muted-foreground py-6 text-center text-[13px]">{t("loading")}</p>
            )}

            {hasMore && !isLoading && (
              <button
                type="button"
                onClick={() => loadOrders(orders?.length ?? 0)}
                className="mt-3 h-11 cursor-pointer text-[13px] text-[#33363c] underline"
              >
                {t("loadMore")}
              </button>
            )}
          </div>
        )}

        {step === "items" && draftOrder && (
          <div className="flex min-h-0 flex-col">
            <div className="flex items-center justify-between px-4 pb-2">
              <span className="text-muted-foreground text-[13px]">
                {t("itemsMeta", { displayId: draftOrder.displayId, count: draftOrder.items.length })}
              </span>
              <button
                type="button"
                onClick={() =>
                  setDraftItems(allDraftChecked ? [] : draftOrder.items.map((item) => item.id))
                }
                className="min-h-8 cursor-pointer px-1 text-[13px] text-[#33363c] underline"
              >
                {allDraftChecked ? t("deselectAll") : t("selectAll")}
              </button>
            </div>
            <div className="flex min-h-0 flex-col overflow-y-auto px-4">
              {draftOrder.items.map((item) => {
                const checked = draftItems.includes(item.id)

                return (
                  <button
                    key={item.id}
                    type="button"
                    role="checkbox"
                    aria-checked={checked}
                    onClick={() =>
                      setDraftItems(
                        checked
                          ? draftItems.filter((id) => id !== item.id)
                          : [...draftItems, item.id]
                      )
                    }
                    className="border-secondary flex cursor-pointer items-center gap-3 border-b py-3 text-left"
                  >
                    <CheckBox checked={checked} />
                    <Thumb src={item.thumbnail} />
                    <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                      <span className="truncate text-sm">{item.title}</span>
                      <span className="text-muted-foreground text-xs">
                        {[item.variantTitle, t("quantity", { count: item.quantity })]
                          .filter(Boolean)
                          .join(" · ")}
                      </span>
                    </span>
                  </button>
                )
              })}
            </div>
            <div className="p-4">
              <CustomButton
                type="button"
                color="primary"
                disabled={draftItems.length === 0}
                onClick={confirmItems}
                className="h-[52px] w-full rounded-xl text-base font-bold"
              >
                {draftItems.length === 0
                  ? t("confirmEmpty")
                  : t("confirmItems", { count: draftItems.length })}
              </CustomButton>
            </div>
          </div>
        )}

        {step === "products" && (
          <div className="flex min-h-0 flex-col gap-3 px-4 pb-6">
            <label className="border-border flex h-11 shrink-0 items-center gap-2 rounded-lg border bg-white px-3">
              <Search className="text-muted-foreground h-[18px] w-[18px]" aria-hidden />
              <input
                type="search"
                value={q}
                onChange={(e) => setQ(e.target.value)}
                aria-label={t("searchAria")}
                placeholder={t("searchPlaceholder")}
                className="flex-1 bg-transparent text-sm outline-none"
              />
            </label>
            <p className="text-muted-foreground text-[13px]">
              {searchResults ? t("searchResults") : t("recentProducts")}
            </p>
            <div className="flex min-h-0 flex-col overflow-y-auto">
              {productList.map((product) => (
                <button
                  key={product.pimMasterId}
                  type="button"
                  onClick={() => pickProduct(product)}
                  className="border-secondary flex cursor-pointer items-center gap-3 border-b py-3 text-left"
                >
                  <Thumb src={product.thumbnail} />
                  <span className="min-w-0 flex-1 truncate text-sm">{product.title}</span>
                </button>
              ))}
              {productList.length === 0 && (
                <p className="text-muted-foreground py-6 text-center text-[13px]">
                  {orders === null && !searchResults ? t("loading") : t("noProducts")}
                </p>
              )}
            </div>
          </div>
        )}
      </Sheet>
    </div>
  )
}
