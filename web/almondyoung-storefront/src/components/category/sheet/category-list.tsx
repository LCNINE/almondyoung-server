import { useScrollSpy } from "@/hooks/use-scroll-spy"
import { StoreProductCategoryTree } from "@/lib/types/medusa-category"
import { startTransition, useEffect, useMemo, useRef, useState } from "react"
import { CategoryListSkeleton } from "./category-list-skeleton"
import { CategorySection } from "./category-section"
import { SidebarTabs } from "./sidebar-tabs"

interface CategoryListProps {
  categories: StoreProductCategoryTree[]
  onNavigate: () => void
}

export function CategoryList({ categories, onNavigate }: CategoryListProps) {
  // 하위 카테고리가 200개를 넘어 한 번에 그리면 메뉴 창이 늦게 뜬다.
  // 창을 먼저 띄우고 목록은 이어서 그린다.
  const [isListShown, setIsListShown] = useState(false)
  useEffect(() => startTransition(() => setIsListShown(true)), [])

  const scrollRef = useRef<HTMLElement>(null)
  const sectionIds = useMemo(
    () => (isListShown ? categories.map((c) => c.id) : []),
    [isListShown, categories]
  )
  const activeId = useScrollSpy(sectionIds, scrollRef)

  const handleTabSelect = (id: string) => {
    const root = scrollRef.current
    if (!root) return
    const el = root.querySelector<HTMLElement>(`[data-section-id="${id}"]`)
    el?.scrollIntoView({ behavior: "smooth", block: "start" })
  }

  if (!isListShown) return <CategoryListSkeleton />

  return (
    <div className="flex flex-1 overflow-hidden">
      <SidebarTabs
        categories={categories}
        activeId={activeId ?? categories[0]?.id ?? null}
        onSelect={handleTabSelect}
      />
      <main ref={scrollRef} className="flex-1 overflow-y-auto bg-white">
        {categories.map((cat) => (
          <CategorySection
            key={cat.id}
            category={cat}
            onNavigate={onNavigate}
          />
        ))}
      </main>
    </div>
  )
}
