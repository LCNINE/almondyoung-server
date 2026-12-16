"use client"

import { useQuantityDiscountNow } from "@/hooks/use-quantity-discount-now"
import { Button } from "@/components/ui/button"
import { Separator } from "@/components/ui/separator"
import { useIntersection } from "@/hooks/use-intersection"
import { addToCart, createBuyNowCart } from "@/lib/api/medusa/cart"
import { getPricesForVariant } from "@/lib/utils/get-product-price"
import {
  getHideMembershipPriceForNonMembers,
  getRequiresMembershipToPurchase,
} from "@/lib/utils/product-card"
import { addedPriceChange, itemQuantityPricing } from "./quantity-pricing"
import LocalizedClientLink from "@/components/shared/localized-client-link"
import {
  CustomerGroupRef,
  isMembershipGroup,
} from "@/lib/utils/membership-group"
import { toGaCurrency, trackEvent } from "@/lib/analytics/gtag"
import { HttpTypes } from "@medusajs/types"
import { isEqual } from "lodash"
import { Loader2 } from "lucide-react"
import {
  useParams,
  usePathname,
  useRouter,
  useSearchParams,
} from "next/navigation"
import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
} from "react"
import { toast } from "sonner"
import { CustomOrderNotice } from "@/domains/almond-template/components/custom-order-notice"
import {
  PrintFileOrderDialog,
  type AttachedPrintFile,
} from "@/domains/almond-template/components/print-file-order-dialog"
import {
  acceptsCustomerFile,
  customerFileExtensions,
  isMadeToOrder,
  printFileSpec,
} from "@/domains/almond-template/lib/customer-print-file"
import { resumeHref } from "@/domains/almond-template/lib/edit-link"
import { PrintFileNotice, PrintSourceButtons } from "./print-source"
import { useTranslations } from "next-intl"
import ProductPreviewPrice from "../product-preview-price"
import { ProductShippingNotice } from "../product-shipping-notice"
import CartAddedModal from "./cart-added-modal"
import { showCartAddedToast } from "@/components/shared/cart-added-toast"
import { isTimeSaleProduct } from "@/lib/utils/time-sale"
import MobileActions from "./mobile-actions"
import OptionSelect from "./option-select"
import { readOptionValueImages } from "./option-images"
import { paperTemplateOf, paperVariantOf } from "../paper-preview/paper"
import { pickPaper } from "../paper-preview/paper-store"
import { AlmondDesignNotice } from "./almond-design-notice"
import { variantForAlmondSize } from "./almond-size-variant"
import { showsMainLabel, withMainLabel } from "./main-item-label"
import SelectedItemRow from "./selected-item-row"
import AddonSelect from "./addon-select"
import { buildCartLines, type AddonChoice } from "@/lib/utils/addon-lines"
import { SelectedItem } from "./types"
import { RestockNotice, hasStockNotice } from "./restock-notice"
import { isWelcomeMembershipProduct } from "@/lib/utils/welcome-membership"
import {
  PRINT_SPECS,
  sizeFromOption,
} from "@/domains/almond-template/lib/catalog"
import { templateProductOf } from "@/domains/almond-template/lib/template-product"
import type { AlmondTemplateSummary } from "@/lib/types/ui/almond-template"
import {
  describeStockShortage,
  getAvailableQuantity,
  isInsufficientInventoryError,
  isVariantSoldOut,
} from "@/lib/utils/cart-availability"

type ProductActionsProps = {
  customer: (HttpTypes.StoreCustomer & { groups: CustomerGroupRef[] }) | null
  product: HttpTypes.StoreProduct
  region: HttpTypes.StoreRegion
  disabled?: boolean
  templates: AlmondTemplateSummary[] | null
  addonChoices?: AddonChoice[]
}

const optionsAsKeymap = (
  variantOptions: HttpTypes.StoreProductVariant["options"]
) => {
  return variantOptions?.reduce((acc: Record<string, string>, varopt: any) => {
    acc[varopt.option_id] = varopt.value
    return acc
  }, {})
}

const getVariantLabel = (
  variant: HttpTypes.StoreProductVariant,
  fallback: string
) => {
  return (
    variant.options?.map((o: any) => o.value).join(" / ") ||
    variant.title ||
    fallback
  )
}

// 재고 확인. 판정은 cart-availability 한 곳에만 둔다 — 장바구니·결제와 기준이 갈리면
// 상세에서 못 담는 것이 결제까지 통과한다.
const isInStock = (v: HttpTypes.StoreProductVariant) => !isVariantSoldOut(v)

export default function ProductActions({
  product,
  disabled,
  customer,
  templates,
  addonChoices = [],
}: ProductActionsProps) {
  const t = useTranslations("productDetail.options")
  const tPrint = useTranslations("productDetail.printFile")
  const [isPending, startTransition] = useTransition()
  const [printFile, setPrintFile] = useState<AttachedPrintFile | null>(null)
  const [fileOrderOpen, setFileOrderOpen] = useState(false)
  const router = useRouter()
  const pathname = usePathname()
  const searchParams = useSearchParams()
  const countryCode = useParams().countryCode as string
  const printProductId = product.metadata?.pimMasterId as string | undefined
  const templateProduct = printProductId
    ? templateProductOf(printProductId, templates ?? [])
    : undefined
  const hasAlmondTemplate = !!templateProduct
  // 고정 목록의 인쇄 완성품은 주문제작이 아니라 안내를 띄우지 않는다
  const isCustomOrder =
    hasAlmondTemplate && !!printProductId && isMadeToOrder(printProductId)

  const paperTemplate = paperTemplateOf(printProductId ?? product.id, templates)
  const paperOption = product.options?.find((option) =>
    option.values?.some(({ value }) => paperVariantOf(value))
  )

  const [paperSelection, setPaperSelection] = useState<{
    productId: string
    value: string
  }>()

  const paperVariant =
    paperSelection?.productId === product.id
      ? paperVariantOf(paperSelection.value)
      : (paperVariantOf(paperOption?.values?.[0]?.value) ?? "uncoated")

  const tPaper = useTranslations("productDetail.paperPreview")
  const paperPreview =
    paperTemplate?.shape === "mini" ? (
      <div
        role="note"
        className="bg-muted flex flex-col gap-1 rounded-lg px-4 py-3"
      >
        <strong className="text-foreground text-sm font-bold">
          {tPaper("standNotice.title")}
        </strong>
        <span className="text-muted-foreground text-[13px] leading-normal">
          {tPaper("standNotice.body")}
        </span>
      </div>
    ) : paperTemplate && paperOption && paperVariant ? (
      <div className="flex flex-col gap-1">
        <p className="text-muted-foreground text-sm">
          {tPaper(`${paperVariant}.description`)}
        </p>
        {(paperTemplate.shape === "card" ||
          paperTemplate.shape === "card_portrait") && (
          <p className="text-muted-foreground text-sm">
            {tPaper("defaultCase")}
          </p>
        )}
      </div>
    ) : null

  const [options, setOptions] = useState<Record<string, string | undefined>>({})
  const [selectedItems, setSelectedItems] = useState<SelectedItem[]>([])
  const [selectedAddons, setSelectedAddons] = useState<SelectedItem[]>([])
  const [priceChange, setPriceChange] = useState<{
    from: number
    to: number
  } | null>(null)
  const [showCartModal, setShowCartModal] = useState(false)

  const isSimple = (product.variants?.length ?? 0) <= 1

  // 변형이 1개뿐이거나 URL 에 v_id 가 있으면 그 변형을 선택 리스트에 넣는다
  useEffect(() => {
    const linkedId = searchParams.get("v_id")
    const variant =
      isSimple && product.variants?.length === 1
        ? product.variants[0]
        : product.variants?.find((item) => item.id === linkedId)
    if (variant) {
      const price = getPricesForVariant(variant)
      if (price) {
        setSelectedItems([
          {
            variantId: variant.id,
            quantity: 1,
            variant,
            price,
            label: getVariantLabel(variant, t("defaultLabel")),
          },
        ])
      }
    }
  }, [product.variants, isSimple])

  const allInStock = selectedItems.every((item) => isInStock(item.variant))

  // 이미 선택된 항목들의 옵션 값 (장바구니에 담긴 variant의 옵션 표시용)
  const optionImages = useMemo(
    () => readOptionValueImages(product.metadata),
    [product.metadata]
  )

  const selectedValuesMap = useMemo(() => {
    const map: Record<string, Set<string>> = {}
    if (!product.options) return map

    for (const option of product.options) {
      const selectedSet = new Set<string>()
      for (const item of selectedItems) {
        const variantOptions = optionsAsKeymap(item.variant.options)
        const value = variantOptions?.[option.id]
        if (value) {
          selectedSet.add(value)
        }
      }
      map[option.id] = selectedSet
    }
    return map
  }, [product.options, selectedItems])

  // 옵션으로 매칭되는 variant 찾기
  const matchedVariant = useMemo(() => {
    if (!product.variants || product.variants.length === 0) return undefined

    // 복합 옵션 상품에서 options가 비어있으면 매칭하지 않음
    // (setOptions({}) 후 빈 옵션의 "기본 품목" variant가 자동 추가되는 것 방지)
    if (!isSimple && Object.keys(options).length === 0) return undefined

    return product.variants.find((v) => {
      const variantOptions = optionsAsKeymap(v.options)
      return isEqual(variantOptions, options)
    })
  }, [product.variants, options, isSimple])

  // 옵션 선택 시: 매칭된 variant를 선택 리스트에 추가
  useEffect(() => {
    if (!matchedVariant || isSimple) return

    const alreadySelected = selectedItems.some(
      (item) => item.variantId === matchedVariant.id
    )
    if (alreadySelected) {
      // 이미 선택된 항목이면 옵션만 초기화
      setOptions({})
      return
    }

    const price = getPricesForVariant(matchedVariant)
    if (!price) return

    setSelectedItems((prev) => [
      ...prev,
      {
        variantId: matchedVariant.id,
        quantity: 1,
        variant: matchedVariant,
        price,
        label: getVariantLabel(matchedVariant, t("defaultLabel")),
      },
    ])
    setOptions({})
  }, [matchedVariant, isSimple, selectedItems, t])

  const setOptionValue = (optionId: string, value: string) => {
    if (optionId === paperOption?.id) {
      setPaperSelection({ productId: product.id, value })
      const picked = paperVariantOf(value)
      if (picked) pickPaper(product.id, picked)
    }

    setOptions((prev) => ({
      ...prev,
      [optionId]: value,
    }))
  }

  const isWelcomeMembership = isWelcomeMembershipProduct(product.tags)

  // 재고 상한 안내. 옵션이 여러 개면 어느 옵션인지 같이 알려준다.
  const stockLimitMessage = useCallback(
    (label: string, max: number, named = !isSimple) => {
      // 재고가 0이면 "0개 이하로 담아주세요" 가 되어버리므로 품절 문구를 쓴다.
      if (max <= 0) {
        return named
          ? t("soldOutToastNamed", { option: label })
          : t("soldOutToast")
      }
      return named
        ? t("stockLimitToastNamed", { option: label, max })
        : t("stockLimitToast", { max })
    },
    [isSimple, t]
  )

  // 수량 변경 (1에서 -1 누르면 삭제, 단 옵션이 하나뿐이면 삭제하지 않음)
  const updateQuantity = useCallback(
    (variantId: string, delta: number) => {
      if (isWelcomeMembership && delta > 0) {
        toast.error(t("welcomeMembershipLimit"))
        return
      }
      setSelectedItems((prev) => {
        const item = prev.find((i) => i.variantId === variantId)
        // 재고 상한을 넘겨 담으려 하면 "품절" 이 아니라 남은 수량을 알려준다.
        // (여기서 막지 않으면 담기 버튼을 눌러야 비로소 실패해 혼란스럽다)
        if (item && delta > 0) {
          const max = getAvailableQuantity(item.variant)
          if (max !== null && item.quantity + delta > max) {
            toast.error(stockLimitMessage(item.label, max))
            return prev
          }
        }
        if (item && item.quantity + delta < 1) {
          // isSimple(옵션 1개)이면 삭제하지 않고 수량 1 유지
          if (isSimple) {
            return prev
          }
          return prev.filter((i) => i.variantId !== variantId)
        }
        return prev.map((i) =>
          i.variantId === variantId ? { ...i, quantity: i.quantity + delta } : i
        )
      })
    },
    [isSimple, isWelcomeMembership, stockLimitMessage, t]
  )

  // 항목 삭제
  const removeItem = useCallback((variantId: string) => {
    setSelectedItems((prev) =>
      prev.filter((item) => item.variantId !== variantId)
    )
  }, [])

  // 특정 항목의 수량을 직접 지정 (input 직접 입력용)
  const setItemQuantity = useCallback(
    (variantId: string, quantity: number) => {
      setSelectedItems((prev) =>
        prev.map((item) => {
          if (item.variantId !== variantId) return item
          // 직접입력으로 재고를 넘기면 상한까지만 반영하고 남은 수량을 안내한다.
          // 재고 0(품절)이면 수량 0 으로 만들지 않고 1 로 둔다 — 담기 시도에서 품절로 안내된다.
          const max = getAvailableQuantity(item.variant)
          if (max !== null && quantity > max) {
            toast.error(stockLimitMessage(item.label, max))
            return { ...item, quantity: Math.max(1, max) }
          }
          return { ...item, quantity }
        })
      )
    },
    [stockLimitMessage]
  )

  const toggleAddon = useCallback((choice: AddonChoice, checked: boolean) => {
    if (!checked) {
      setSelectedAddons((prev) =>
        prev.filter((item) => item.variantId !== choice.variantId)
      )

      return
    }

    const price = getPricesForVariant(choice.variant)
    if (!price || choice.soldOut) return

    setSelectedAddons((prev) =>
      prev.some((item) => item.variantId === choice.variantId)
        ? prev
        : [
            ...prev,
            {
              variantId: choice.variantId,
              quantity: 1,
              variant: choice.variant,
              price,
              label: choice.label,
            },
          ]
    )
  }, [])

  const removeAddon = useCallback((variantId: string) => {
    setSelectedAddons((prev) =>
      prev.filter((item) => item.variantId !== variantId)
    )
  }, [])

  const setAddonQuantity = useCallback(
    (variantId: string, quantity: number) => {
      setSelectedAddons((prev) =>
        prev.map((item) => {
          if (item.variantId !== variantId) return item

          const max = getAvailableQuantity(item.variant)
          if (max !== null && quantity > max) {
            toast.error(stockLimitMessage(item.label, max, true))

            return { ...item, quantity: Math.max(1, max) }
          }

          return { ...item, quantity: Math.max(1, quantity) }
        })
      )
    },
    [stockLimitMessage]
  )

  const updateAddonQuantity = useCallback(
    (variantId: string, delta: number) => {
      const item = selectedAddons.find((i) => i.variantId === variantId)
      if (!item) return

      setAddonQuantity(variantId, item.quantity + delta)
    },
    [selectedAddons, setAddonQuantity]
  )

  // 수량 할인: 옵션별 수량으로 장바구니와 같은 개당 가격을 계산한다(표시가 = 결제가).
  const isMember = isMembershipGroup(customer?.groups)
  const pricingNow = useQuantityDiscountNow([product.metadata])
  const pricingContext = useMemo(
    () => ({
      isMember,
      hideMemberPrices: getHideMembershipPriceForNonMembers(product),
      now: pricingNow,
    }),
    [isMember, product, pricingNow]
  )
  const pricingOf = useCallback(
    (item: SelectedItem) =>
      itemQuantityPricing(item.variant, product, item.quantity, pricingContext),
    [product, pricingContext]
  )
  const focusItem = selectedItems[selectedItems.length - 1]

  // 총 수량 & 총 가격
  const addonsTotal = selectedAddons.reduce(
    (sum, item) => sum + item.price.calculated_price_number * item.quantity,
    0
  )
  const totalQuantity = [...selectedItems, ...selectedAddons].reduce(
    (sum, item) => sum + item.quantity,
    0
  )
  const totalPrice =
    selectedItems.reduce(
      (sum, item) => sum + pricingOf(item).unitPrice * item.quantity,
      0
    ) + addonsTotal
  const templateVariant =
    selectedItems.length === 1 ? selectedItems[0].variant : undefined
  const printKind = templateProduct?.kind
  const optionLabel =
    templateVariant?.options?.map((option) => option.value).join(" ") ?? ""
  // 게시한 상품은 옵션에 크기가 없어 시안 크기를 쓴다
  const printSize = printKind
    ? (templateProduct?.size ??
      sizeFromOption(printKind, optionLabel) ??
      PRINT_SPECS[printKind].sizes[0])
    : undefined
  const almondDesignId = searchParams.get("almond_design")
  const almondDesignSize = searchParams.get("almond_size")
  const almondSizeMismatch =
    !!almondDesignId &&
    !!almondDesignSize &&
    !!templateVariant &&
    !!printSize &&
    printSize.join("x") !== almondDesignSize
  const almondDesignShown =
    hasAlmondTemplate &&
    !!almondDesignId &&
    /^[0-9a-f-]{36}$/.test(almondDesignId)
  const almondSizeHint = almondSizeMismatch
    ? t("almondDesignSizeHint", {
        size: (almondDesignSize ?? "").replace("x", "×"),
      })
    : undefined
  const almondSizeVariant =
    almondSizeMismatch && printKind && almondDesignSize
      ? variantForAlmondSize(
          product.variants,
          printKind,
          almondDesignSize,
          (variant) => !!getPricesForVariant(variant)
        )
      : undefined
  const pickAlmondSize = () => {
    const price = almondSizeVariant && getPricesForVariant(almondSizeVariant)
    if (!almondSizeVariant || !price) return

    setSelectedItems([
      {
        variantId: almondSizeVariant.id,
        quantity: 1,
        variant: almondSizeVariant,
        price,
        label: getVariantLabel(almondSizeVariant, t("defaultLabel")),
      },
    ])
  }
  const almondPickSize = almondSizeVariant
    ? {
        label: t("almondDesignPickSize", {
          size: (almondDesignSize ?? "").replace("x", "×"),
        }),
        onPick: pickAlmondSize,
      }
    : undefined
  const almondDesignMetadata =
    !almondSizeMismatch &&
    (hasAlmondTemplate || templates === null) &&
    templateVariant &&
    almondDesignId &&
    /^[0-9a-f-]{36}$/.test(almondDesignId)
      ? { almond_design_id: almondDesignId, print_kind: printKind }
      : undefined
  // 고객 파일은 고른 크기에 맞춰 만든 것이라 크기가 바뀌면 떼어 낸다
  const printSizeKey = printSize?.join("x")
  useEffect(() => {
    setPrintFile(null)
  }, [printSizeKey])
  const canOrderWithFile =
    !!printKind &&
    acceptsCustomerFile(printKind) &&
    !!templateVariant &&
    !!printSize &&
    !almondDesignShown
  const printFileMetadata =
    canOrderWithFile && printFile
      ? {
          print_file_id: printFile.id,
          print_file_name: printFile.name,
          print_kind: printKind,
        }
      : undefined
  const lineMetadata = almondDesignMetadata ?? printFileMetadata
  // 템플릿으로 게시한 주문제작 상품은 시안이나 고객 파일이 있어야 인쇄할 것이 생긴다. 완성품은 그대로 산다
  const needsPrintSource = isCustomOrder && !lineMetadata
  const openFileOrder = () => {
    if (!customer) {
      startTransition(() => {
        throw new Error("UNAUTHORIZED")
      })
      return
    }

    setFileOrderOpen(true)
  }

  const editHref = almondDesignShown
    ? resumeHref(searchParams.get("almond_edit"))
    : undefined
  const templateHref =
    editHref ??
    (hasAlmondTemplate && templateVariant
      ? `/almond-template?product=${printProductId}&variant=${templateVariant.id}${printSize ? `&size=${printSize.join("x")}` : ""}`
      : undefined)
  const templateLabel = editHref ? tPrint("editDesignButton") : undefined

  // URL에 첫 번째 선택 variant ID 동기화
  useEffect(() => {
    const params = new URLSearchParams(searchParams.toString())
    const value = selectedItems.length > 0 ? selectedItems[0].variantId : null

    if (params.get("v_id") === value) return

    if (value) {
      params.set("v_id", value)
    } else {
      params.delete("v_id")
    }

    window.history.replaceState(null, "", pathname + "?" + params.toString())
  }, [selectedItems, pathname, searchParams])

  const actionsRef = useRef<HTMLDivElement>(null)
  const inView = useIntersection(actionsRef, "0px")

  const membersOnlyPurchase =
    !isMembershipGroup(customer?.groups) &&
    getRequiresMembershipToPurchase(product)

  const disabledLabel =
    selectedItems.length === 0
      ? t("selectPlaceholder")
      : !allInStock
        ? t("soldOut")
        : almondSizeMismatch
          ? t("almondDesignSizeMismatch")
          : null

  // 재고부족 응답을 사람 말로 바꾼다. 요청 수량이 이미 남은 재고를 넘었으면 남은 수량을 알려주고,
  // 재고 안인데도 실패했으면 장바구니에 담긴 수량과 합쳐 넘긴 경우이므로 그렇게 안내한다.
  const stockError = (
    variant: HttpTypes.StoreProductVariant | undefined,
    label: string,
    quantity: number,
    named?: boolean
  ) => {
    const max = getAvailableQuantity(variant)
    switch (describeStockShortage({ available: max, quantity })) {
      case "sold-out":
      case "exceeds-stock":
        return stockLimitMessage(label, max!, named)
      case "cart-sum":
        return t("stockConflictToast")
      default:
        return t("stockShortToast")
    }
  }

  const trackAddToCart = (items: SelectedItem[]) => {
    trackEvent("add_to_cart", {
      currency: toGaCurrency(items[0]?.price.currency_code),
      value: items.reduce(
        (sum, i) => sum + pricingOf(i).unitPrice * i.quantity,
        0
      ),
      items: items.map((i) => ({
        item_id: product.id,
        item_name: product.title,
        item_variant: i.label,
        price: pricingOf(i).unitPrice,
        quantity: i.quantity,
      })),
    })
  }

  const membershipSavingsOf = (items: SelectedItem[]) => {
    if (!isMember || isTimeSaleProduct(product)) return 0

    return items.reduce((sum, item) => {
      const price = item.variant.calculated_price
      const saved =
        (price?.original_amount ?? 0) - (price?.calculated_amount ?? 0)

      return sum + Math.max(0, saved) * item.quantity
    }, 0)
  }

  const cartLines = () =>
    buildCartLines(
      selectedItems.map(({ variantId, quantity }) => ({ variantId, quantity })),
      selectedAddons.map(({ variantId, quantity }) => ({
        variantId,
        quantity,
      })),
      lineMetadata,
      () => crypto.randomUUID()
    )

  // 장바구니 담기
  const handleAddToCart = () => {
    if (selectedItems.length === 0 || almondSizeMismatch || needsPrintSource)
      return

    setPriceChange(null)

    const lines = cartLines()
    const entries = [...selectedItems, ...selectedAddons]

    startTransition(async () => {
      try {
        let priceChanged = false

        for (let index = 0; index < lines.length; index++) {
          const line = lines[index]
          const item = entries[index]
          const isAddon = index >= selectedItems.length
          const result = await addToCart({
            variantId: line.variantId,
            quantity: line.quantity,
            countryCode,
            metadata: line.metadata,
          })
          // 세일이 방금 끝났으면 화면이 보여준 가격과 담긴 가격이 다르다. 조용히 넘기면
          // "4,491원인 줄 알고 담았는데 4,990원" 이 된다.
          const pricing = isAddon ? null : pricingOf(item)
          const change = addedPriceChange({
            shown: pricing?.unitPrice ?? item.price.calculated_price_number,
            added: result.unitPrice,
            hasTiers:
              !!pricing &&
              (pricing.appliedPercent !== null || pricing.next !== null),
          })
          if (change) {
            priceChanged = true
            setPriceChange(change)
          }
          if (result.error) {
            // 담기 직전에 상한을 이미 걸러주므로, 여기까지 온 재고부족은 "이 옵션이 품절" 이 아니라
            // 장바구니에 이미 담긴 수량과 합쳐 재고를 넘긴 경우다(또는 방금 재고가 줄었거나).
            toast.error(
              isInsufficientInventoryError(result.error)
                ? stockError(
                    item.variant,
                    item.label,
                    item.quantity,
                    isAddon || undefined
                  )
                : result.error
            )
            return
          }
        }
        trackAddToCart(selectedItems)

        // 담긴 가격이 화면과 다르면 모달로 알리고, 아니면 담기 완료 토스트만 띄운다
        if (priceChanged) {
          setShowCartModal(true)
          return
        }

        showCartAddedToast({
          title: product.title ?? "",
          thumbnail: product.thumbnail || product.images?.[0]?.url,
          membershipSavings: membershipSavingsOf(selectedItems),
          productMetadata: product.metadata,
        })
      } catch (error: unknown) {
        const err = error as Error & { digest?: string }
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
          throw error
        }
        toast.error(t("addCartFail"))
      }
    })
  }

  // 바로구매
  const handleBuyNow = () => {
    if (selectedItems.length === 0 || almondSizeMismatch || needsPrintSource)
      return

    startTransition(async () => {
      try {
        if (!customer) throw new Error("UNAUTHORIZED")

        const result = await createBuyNowCart({
          countryCode,
          items: cartLines(),
        })
        if (result.error) {
          const offending = selectedItems[0]
          toast.error(
            !isInsufficientInventoryError(result.error)
              ? result.error
              : selectedAddons.length > 0
                ? t("stockShortToast")
                : stockError(
                    offending?.variant,
                    offending?.label ?? "",
                    offending?.quantity ?? 1
                  )
          )
          return
        }
        router.push(`/${countryCode}/checkout?cartId=${result.cartId}`)
      } catch (error: unknown) {
        const err = error as Error & { digest?: string }
        if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
          throw error
        }
      }
    })
  }

  return (
    <>
      <div
        className="hidden xl:flex xl:min-h-0 xl:flex-1 xl:flex-col"
        ref={actionsRef}
      >
        {/* 스크롤 영역: 옵션/선택목록이 길어져도 구매 버튼은 하단에 고정됨 */}
        <div className="flex min-h-0 flex-1 flex-col gap-y-2 overflow-y-auto pb-2">
          <ProductPreviewPrice
            hasMembership={isMember}
            product={product}
            focusVariant={focusItem?.variant}
            quantity={focusItem?.quantity}
            onSelectQuantity={
              focusItem && !isWelcomeMembership
                ? (q) => setItemQuantity(focusItem.variantId, q)
                : undefined
            }
          />
          <ProductShippingNotice product={product} className="pb-2" />

          <Separator />

          {almondDesignShown && (
            <AlmondDesignNotice
              designId={almondDesignId}
              attached={!!almondDesignMetadata}
              hint={almondSizeHint}
              pickSize={almondPickSize}
            />
          )}

          {printFile && printFileMetadata && (
            <PrintFileNotice file={printFile} onChange={openFileOrder} />
          )}

          {/* 옵션 선택 - variant가 2개 이상일 때만 표시 */}
          {!isSimple && (
            <div className="flex flex-col gap-y-4 py-2">
              {(product.options || []).map((option) => (
                <div key={option.id}>
                  <OptionSelect
                    option={option}
                    current={options[option.id]}
                    updateOption={setOptionValue}
                    title={option.title ?? ""}
                    variants={product.variants}
                    selectedOptions={options}
                    selectedValues={selectedValuesMap[option.id]}
                    optionImages={optionImages}
                    disabled={!!disabled || isPending}
                  />
                </div>
              ))}
            </div>
          )}

          {paperPreview}

          <AddonSelect
            choices={addonChoices}
            selectedIds={selectedAddons.map((item) => item.variantId)}
            onToggle={toggleAddon}
            disabled={!!disabled || isPending}
          />

          {/* 선택된 항목 리스트 */}
          {selectedItems.length + selectedAddons.length > 0 && (
            <>
              {!isSimple && <Separator />}
              <div className="flex flex-col gap-3 py-2">
                {selectedItems.map((item) => (
                  <SelectedItemRow
                    key={item.variantId}
                    item={withMainLabel(
                      item,
                      product,
                      isSimple,
                      selectedAddons.length > 0
                    )}
                    product={product}
                    size="md"
                    showLabel={showsMainLabel(
                      isSimple,
                      selectedAddons.length > 0
                    )}
                    showRemove={!isSimple}
                    incrementDisabled={
                      isWelcomeMembership && item.quantity >= 1
                    }
                    directInputDisabled={isWelcomeMembership}
                    onDecrement={() => updateQuantity(item.variantId, -1)}
                    onIncrement={() => updateQuantity(item.variantId, 1)}
                    onQuantityChange={(val) =>
                      setItemQuantity(item.variantId, val)
                    }
                    onEmptyInput={() => setItemQuantity(item.variantId, 0)}
                    onInvalidBlur={() => {
                      setItemQuantity(item.variantId, 1)
                      toast.info(t("minQtyOne"))
                    }}
                    onRemove={() => removeItem(item.variantId)}
                    pricing={pricingOf(item)}
                    onAddQuantity={(count) =>
                      updateQuantity(item.variantId, count)
                    }
                  />
                ))}
                {selectedAddons.map((item) => (
                  <SelectedItemRow
                    key={`addon-${item.variantId}`}
                    item={item}
                    product={product}
                    size="md"
                    addon
                    onDecrement={() => updateAddonQuantity(item.variantId, -1)}
                    onIncrement={() => updateAddonQuantity(item.variantId, 1)}
                    onQuantityChange={(val) =>
                      setAddonQuantity(item.variantId, val)
                    }
                    onInvalidBlur={() => {
                      setAddonQuantity(item.variantId, 1)
                      toast.info(t("minQtyOne"))
                    }}
                    onRemove={() => removeAddon(item.variantId)}
                  />
                ))}
              </div>
            </>
          )}

          {/* 구매수량 / 총 가격 */}
          {selectedItems.length + selectedAddons.length > 0 && (
            <>
              <Separator />
              <div className="flex items-center justify-between py-2">
                <span className="text-sm font-bold">
                  {t("totalQty", { count: totalQuantity })}
                </span>
                <span className="text-xl font-bold">
                  {t("totalPrice", { amount: totalPrice.toLocaleString() })}
                </span>
              </div>
            </>
          )}

          {isCustomOrder && <CustomOrderNotice className="my-2" />}
        </div>

        {/* 하단 고정 액션 버튼 (스크롤 영역 밖) */}
        <div
          className="flex w-full flex-col gap-2 border-t border-gray-200 bg-white py-4"
          data-testid="mobile-actions"
        >
          <PrintSourceButtons
            templateHref={templateHref}
            templateLabel={templateLabel}
            onFileOrder={canOrderWithFile ? openFileOrder : undefined}
          />
          {needsPrintSource ? (
            <p className="text-muted-foreground text-center text-xs">
              {tPrint("sourceRequired")}
            </p>
          ) : (
            <div className="flex w-full gap-x-3">
              {/* TODO: 재입고 알림 기능 추가 후 활성화
          {!allInStock && selectedItems.length > 0 ? (
            <Button
              variant="default"
              className="w-full h-12 gap-2 text-base font-medium cursor-pointer"
              data-testid="restock-alert-button"
            >
              <Bell className="w-5 h-5" />
              재입고 알림 받기
            </Button>
          ) : ( ... )} */}

              {membersOnlyPurchase ? (
                <LocalizedClientLink
                  href="/mypage/membership"
                  className="w-full"
                >
                  <Button
                    className="h-12 w-full cursor-pointer text-base font-medium"
                    data-testid="members-only-cta"
                  >
                    {t("membersOnlyCta")}
                  </Button>
                </LocalizedClientLink>
              ) : !allInStock && selectedItems.length > 0 ? (
                <div className="w-full">
                  {hasStockNotice(selectedItems.map((i) => i.variant)) ? (
                    <RestockNotice
                      variants={selectedItems.map((i) => i.variant)}
                    />
                  ) : (
                    <Button
                      variant="default"
                      disabled
                      className="h-12 w-full cursor-pointer text-base font-medium"
                      data-testid="sold-out-button"
                    >
                      {t("soldOut")}
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <Button
                    variant="outline"
                    onClick={handleAddToCart}
                    disabled={!!disabledLabel || !!disabled || isPending}
                    className="border-primary text-primary hover:text-primary/80 h-12 w-full flex-1 cursor-pointer text-base hover:bg-transparent"
                    data-testid="add-product-button"
                  >
                    {isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      (disabledLabel ?? t("addToCart"))
                    )}
                  </Button>

                  <Button
                    onClick={handleBuyNow}
                    disabled={!!disabledLabel || !!disabled || isPending}
                    className="h-12 w-full flex-1 cursor-pointer text-base"
                    data-testid="buy-now-button"
                  >
                    {isPending ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      (disabledLabel ?? t("buyNow"))
                    )}
                  </Button>
                </>
              )}
            </div>
          )}
        </div>
      </div>

      <MobileActions
        paperPreview={paperPreview}
        product={product}
        options={options}
        setOptionValue={setOptionValue}
        selectedItems={selectedItems}
        updateQuantity={updateQuantity}
        removeItem={removeItem}
        addonChoices={addonChoices}
        selectedAddons={selectedAddons}
        toggleAddon={toggleAddon}
        updateAddonQuantity={updateAddonQuantity}
        removeAddon={removeAddon}
        selectedValuesMap={selectedValuesMap}
        totalQuantity={totalQuantity}
        totalPrice={totalPrice}
        pricingOf={pricingOf}
        pricingContext={pricingContext}
        isSimple={isSimple}
        isWelcomeMembership={isWelcomeMembership}
        membersOnlyPurchase={membersOnlyPurchase}
        inStock={allInStock}
        handleAddToCart={handleAddToCart}
        handleBuyNow={handleBuyNow}
        isPending={isPending}
        show={!inView && !fileOrderOpen}
        templateHref={templateHref}
        templateLabel={templateLabel}
        onFileOrder={canOrderWithFile ? openFileOrder : undefined}
        printFile={printFileMetadata ? printFile : null}
        purchaseHidden={needsPrintSource}
        designAttached={!!almondDesignMetadata}
        showCustomOrderNotice={isCustomOrder}
        almondDesignId={almondDesignShown ? almondDesignId : undefined}
        almondDesignHint={almondSizeHint}
        almondPickSize={almondPickSize}
        blockedLabel={
          almondSizeMismatch ? t("almondDesignSizeMismatch") : undefined
        }
      />

      {canOrderWithFile && printKind && printSize && (
        <PrintFileOrderDialog
          open={fileOrderOpen}
          onOpenChange={setFileOrderOpen}
          extensions={customerFileExtensions(printKind)}
          spec={printFileSpec(printKind, printSize)}
          onUploaded={setPrintFile}
        />
      )}

      <CartAddedModal
        open={showCartModal}
        onOpenChange={setShowCartModal}
        isPending={isPending}
        product={product}
        priceChange={priceChange}
      />
    </>
  )
}
