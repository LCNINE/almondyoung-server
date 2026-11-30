import { getBestProductsByCategory } from "@/domains/home/actions"
import { InterestSelectorBanner } from "@/domains/home/components/interest/interest-selector-banner"
import { retrieveCustomer } from "@/lib/api/medusa/customer"
import { getRegion } from "@/lib/api/medusa/regions"
import { getWishlist } from "@/lib/api/users/wishlist"
import {
  INTEREST_BEST_LIMIT,
  INTEREST_CANDIDATE_CATEGORIES,
} from "@/lib/constants/categories"
import {
  getInterestBannerDismissed,
  getInterestCategoryKeys,
} from "@lib/data/cookies"

interface InterestCategoriesSlotProps {
  countryCode: string
}

export async function isInterestBannerVisible(): Promise<boolean> {
  return !(await getInterestBannerDismissed())
}

/*───────────────────────────
 * 홈 관심 분야 슬롯. 1주일 보지 않기를 눌렀으면 비운다.
 * 이미 고른 분야 베스트만 서버에서 받고, 새로 고른 분야는 누를 때 받는다.
 *──────────────────────────*/
export async function InterestCategoriesSlot({
  countryCode,
}: InterestCategoriesSlotProps) {
  if (await getInterestBannerDismissed()) return null

  const [selectedKeys, region, customer] = await Promise.all([
    getInterestCategoryKeys(),
    getRegion(countryCode),
    retrieveCustomer(),
  ])

  const selectedCategories = INTEREST_CANDIDATE_CATEGORIES.filter((cat) =>
    selectedKeys.includes(cat.key)
  )

  const [wishlist, bestEntries] = await Promise.all([
    customer ? getWishlist().catch(() => []) : Promise.resolve([]),
    Promise.all(
      selectedCategories.map((cat) =>
        getBestProductsByCategory({
          handle: cat.handle,
          regionId: region?.id,
          limit: INTEREST_BEST_LIMIT,
        })
          .then((products) => [cat.key, products] as const)
          .catch(() => null)
      )
    ),
  ])

  // 실패한 분야는 빼 두어 화면에서 다시 받게 한다
  const initialBestByKey = Object.fromEntries(
    bestEntries.filter((entry) => entry !== null)
  )

  return (
    <InterestSelectorBanner
      initialKeys={selectedKeys}
      initialBestByKey={initialBestByKey}
      customer={customer}
      wishlistIds={wishlist.map((item) => item.productId)}
    />
  )
}
