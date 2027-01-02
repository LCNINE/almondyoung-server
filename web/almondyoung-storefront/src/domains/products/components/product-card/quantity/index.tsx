import { Badge } from "@/components/ui/badge"
import DangerCircleIcon from "@/icons/danger-circle-icon"
import { DATE_FORMATS, formatDate } from "@/lib/utils/format-date"
import { HttpTypes } from "@medusajs/types"
import { Calendar } from "lucide-react"
import { useMemo } from "react"
import { useTranslations } from "next-intl"
import { pickEarliestRestock } from "domains/products/product-details/components/product-actions/restock"
import { PartialSoldOutDialog } from "./partial-sold-out-dialog"
import { calculateStockStatus } from "./stock-status"

interface Props {
  product: HttpTypes.StoreProduct
}

export function Quantity({ product }: Props) {
  const t = useTranslations("productCard")
  const status = useMemo(() => calculateStockStatus(product), [product])

  switch (status.kind) {
    case "soldOut": {
      // 품절 카드: 입고예정 있으면 재입고 날짜 표시, 없으면 품절 배지
      const restockDate = pickEarliestRestock(product.variants ?? [])?.date
      return restockDate ? (
        <span className="text-mint-deep inline-flex items-center gap-1 text-[11px] font-medium">
          <Calendar className="h-3 w-3" aria-hidden="true" />
          {formatDate(restockDate, DATE_FORMATS.KO_DOT)} 재입고
        </span>
      ) : (
        <div>
          {/* TODO: 대체 상품 보기 버튼 및 기능 추가 필요 */}
          <Badge
            variant="secondary"
            className="bg-gray-200 font-bold hover:bg-gray-200"
          >
            {t("stock.soldOut")}
          </Badge>
        </div>
      )
    }
    case "partialSoldOut":
      return (
        <PartialSoldOutDialog
          product={product}
          variants={product.variants ?? []}
          total={status.total}
        />
      )
    case "lowStock":
      return (
        <span className="inline-flex items-center gap-1 text-[12px] font-medium text-red-500">
          <DangerCircleIcon aria-hidden="true" />
          {t("stock.low", { count: status.total })}
        </span>
      )
    case "inStock":
      return (
        <span className="text-[12px] font-medium text-gray-600">
          {t("stock.count", { count: status.total })}
        </span>
      )
    case "plenty":
      return (
        <span className="text-[12px] font-medium text-gray-600">
          {t("stock.plenty")}
        </span>
      )
    case "untracked":
    default:
      return null
  }
}
