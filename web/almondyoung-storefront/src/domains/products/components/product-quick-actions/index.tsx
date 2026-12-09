"use client"

import { Button } from "@/components/ui/button"
import { useAddToCart } from "@hooks/api/use-add-to-cart"
import { toGaCurrency, trackEvent } from "@/lib/analytics/gtag"
import { cn } from "@/lib/utils"
import { showActionToast } from "@/components/shared/action-toast"
import { showCartAddedToast } from "@/components/shared/cart-added-toast"
import { AnimatedHeart } from "@/components/shared/animated-heart"
import { Check, Heart, Minus, Plus, ShoppingCart } from "lucide-react"
import { useEffect, useState, useTransition } from "react"
import { toast } from "sonner"
import { useTranslations } from "next-intl"
import { Spinner } from "@/components/shared/spinner"
import { toggleWishlist } from "@lib/api/users/wishlist"
import { QuickAddDrawer } from "../quick-add-drawer"
import { useRouter } from "next/navigation"
import { madeToOrderMasterIds } from "./made-to-order"

interface ProductQuickActionsProps {
  productId: string
  productHandle: string
  productTitle?: string
  productImage?: string
  variantId?: string
  /** GA4 add_to_cart 용 단가 (원 단위 정수) */
  productPrice?: number
  productCurrency?: string
  isSingleOption: boolean
  isWishlisted?: boolean
  countryCode?: string
  onWishlistChange?: (isWishlisted: boolean) => void
  /** 장바구니 담기가 성공했을 때 */
  onAddedToCart?: () => void
  isWelcomeMembership?: boolean
  /** 멤버십 전용 구매 상품을 비회원이 보는 중인지 */
  membersOnlyPurchase?: boolean
  /** PIM 상품 id. 주문제작 인쇄 상품이면 바로 담지 않고 상세페이지로 보낸다 */
  printMasterId?: string
}

/**
 * 상품 카드 퀵 액션 버튼 (찜하기 + 장바구니)
 * - 찜하기: 토글
 * - 장바구니: 단일 옵션이면 인라인 수량 선택, 다중 옵션이면 상세페이지로
 */
export function ProductQuickActions({
  productId,
  productHandle,
  printMasterId,
  productTitle = "",
  productImage,
  variantId,
  productPrice = 0,
  productCurrency,
  isSingleOption,
  isWishlisted: initialWishlisted = false,
  countryCode = "kr",
  onWishlistChange,
  onAddedToCart,
  isWelcomeMembership = false,
  membersOnlyPurchase = false,
}: ProductQuickActionsProps) {
  const t = useTranslations("productCard")
  const [isPending, startTransition] = useTransition()
  const { addToCart, isLoading: isCartLoading } = useAddToCart()
  const router = useRouter()

  // 담기를 누르기 전에 받아 둬서 클릭이 서버를 기다리지 않게 한다
  useEffect(() => {
    if (printMasterId) {
      void madeToOrderMasterIds()
    }
  }, [printMasterId])

  const [showQuantitySelector, setShowQuantitySelector] = useState(false)
  const [quantity, setQuantity] = useState(1)
  const [isAddedToCart, setIsAddedToCart] = useState(false)
  const [isWishlisted, setIsWishlisted] = useState(initialWishlisted)
  const [showQuickAddDrawer, setShowQuickAddDrawer] = useState(false)

  // 찜하기 토글
  const handleWishlistToggle = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    // 처리 중이면 무시 — disabled 쓰면 pointer-events-none 때문에
    // 두 번째 클릭이 부모 Link로 전파되어 페이지 이동함
    if (isPending) return

    // 낙관적 업데이트
    const nextWishlisted = !isWishlisted
    setIsWishlisted(nextWishlisted)

    startTransition(async () => {
      try {
        await toggleWishlist(productId)
        onWishlistChange?.(nextWishlisted)
        if (nextWishlisted) {
          showActionToast({
            icon: (
              <Heart className="h-7 w-7" fill="currentColor" strokeWidth={0} />
            ),
            label: t("wishlistToast"),
          })
        } else {
          showActionToast({
            icon: <Heart className="h-7 w-7" strokeWidth={2.5} />,
            label: t("wishlistToast"),
            variant: "default",
          })
        }
      } catch (e) {
        setIsWishlisted(!nextWishlisted)

        const error = e as Error & { status?: number; digest?: string }
        if (
          error.status === 401 ||
          error.digest === "UNAUTHORIZED" ||
          error.message?.includes("UNAUTHORIZED")
        ) {
          toast.error(t("loginRequired"))
        } else {
          toast.error(t("wishlistError"))
        }
      }
    })
  }

  // 장바구니 버튼 클릭
  const handleCartClick = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    // 주문제작 인쇄 상품은 시안이나 내 파일을 붙여야 하니 상세페이지에서 고르게 한다
    if (printMasterId) {
      void madeToOrderMasterIds().then((ids) => {
        if (ids.has(printMasterId)) {
          router.push(`/${countryCode}/products/${productHandle}`)
          return
        }

        openCartChoice()
      })
      return
    }

    openCartChoice()
  }

  const openCartChoice = () => {
    if (!isSingleOption) {
      // 다중 옵션: 퀵 옵션 선택 Drawer
      setShowQuickAddDrawer(true)
      return
    }

    // 단일 옵션: 수량 선택 UI 표시
    setShowQuantitySelector(true)
  }

  // 수량 변경
  const handleQuantityChange = (delta: number, e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    if (isWelcomeMembership && delta > 0) {
      toast.error(t("welcomeMembershipLimit"))
      return
    }
    setQuantity((prev) => Math.max(1, prev + delta))
  }

  // 장바구니 담기
  const handleAddToCart = async (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()

    if (!variantId) {
      toast.error(t("productNotFound"))
      return
    }

    const result = await addToCart({ variantId, quantity })

    if (result?.success) {
      trackEvent("add_to_cart", {
        currency: toGaCurrency(productCurrency),
        value: productPrice * quantity,
        items: [
          {
            item_id: productId,
            item_name: productTitle,
            price: productPrice,
            quantity,
          },
        ],
      })
      onAddedToCart?.()
      setIsAddedToCart(true)
      showCartAddedToast({ title: productTitle, thumbnail: productImage })
      // 2초 후 초기화
      setTimeout(() => {
        setShowQuantitySelector(false)
        setIsAddedToCart(false)
        setQuantity(1)
      }, 2000)
    }
  }

  // 수량 선택 닫기
  const handleClose = (e: React.MouseEvent) => {
    e.preventDefault()
    e.stopPropagation()
    setShowQuantitySelector(false)
    setQuantity(1)
  }

  return (
    <>
      <QuickAddDrawer
        open={showQuickAddDrawer}
        onOpenChange={setShowQuickAddDrawer}
        productId={productId}
        productTitle={productTitle}
        productImage={productImage}
        countryCode={countryCode}
        isWelcomeMembership={isWelcomeMembership}
        onAdded={onAddedToCart}
      />
      <div className="pointer-events-auto absolute right-2 bottom-2 z-10 flex flex-col items-end gap-1.5">
        {/* 찜하기 버튼 - 모바일에서는 항상 표시, 데스크탑에서는 호버 시 표시 */}
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            "h-8 w-8 rounded-full border border-white/20 bg-white/80 shadow-sm backdrop-blur-sm",
            "transition-all duration-200 hover:scale-105 hover:bg-white active:scale-95",
            "md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100",
            isPending && "opacity-50"
          )}
          onClick={handleWishlistToggle}
          aria-label={t("wishlistToast")}
          aria-pressed={isWishlisted}
          aria-disabled={isPending}
        >
          <AnimatedHeart
            isActive={isWishlisted}
            className="h-4 w-4"
            inactiveColor="text-gray-600"
          />
        </Button>

        {membersOnlyPurchase ? null : !showQuantitySelector ? (
          <Button
            variant="ghost"
            size="icon"
            className={cn(
              "h-8 w-8 rounded-full border border-white/20 bg-white/80 shadow-sm backdrop-blur-sm",
              "transition-all duration-200 hover:scale-105 hover:bg-white active:scale-95",
              "md:opacity-0 md:group-focus-within:opacity-100 md:group-hover:opacity-100"
            )}
            onClick={handleCartClick}
            aria-label={t("addToCartAria")}
          >
            <ShoppingCart className="h-4 w-4 text-gray-600" />
          </Button>
        ) : (
          <div
            className="flex items-center gap-1 rounded-full border border-white/20 bg-white/95 px-2 py-1 shadow-md backdrop-blur-sm"
            onClick={(e) => e.preventDefault()}
          >
            {isAddedToCart ? (
              <div className="flex items-center gap-1 px-2">
                <Check className="h-4 w-4 text-green-600" />
                <span className="text-xs font-medium text-green-600">
                  {t("added")}
                </span>
              </div>
            ) : (
              <>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 rounded-full p-0 hover:bg-gray-100"
                  onClick={(e) => handleQuantityChange(-1, e)}
                  disabled={quantity <= 1}
                >
                  <Minus className="h-3 w-3" />
                </Button>
                <span className="min-w-[20px] text-center text-sm font-medium">
                  {quantity}
                </span>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-6 w-6 rounded-full p-0 hover:bg-gray-100"
                  onClick={(e) => handleQuantityChange(1, e)}
                  disabled={isWelcomeMembership && quantity >= 1}
                >
                  <Plus className="h-3 w-3" />
                </Button>
                <Button
                  variant="ghost"
                  size="sm"
                  className="bg-primary hover:bg-primary/90 ml-1 h-6 rounded-full px-2 text-xs text-white hover:text-white"
                  onClick={(event) => void handleAddToCart(event)}
                  disabled={isCartLoading}
                >
                  {isCartLoading ? (
                    <Spinner size="sm" color="white" />
                  ) : (
                    t("add")
                  )}
                </Button>
                <Button
                  variant="ghost"
                  size="icon"
                  className="h-5 w-5 rounded-full p-0 text-gray-400 hover:bg-gray-100"
                  onClick={handleClose}
                >
                  <span className="text-xs">X</span>
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </>
  )
}
