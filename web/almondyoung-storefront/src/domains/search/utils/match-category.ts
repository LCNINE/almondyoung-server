// 검색어 ↔ 카테고리 이름 대조. 검색어가 카테고리 이름과 「통째로」 같을 때만 맞춘다 —
// 손님이 「펌제」라고 하면 펌제 진열대로 데려가되, 「브러쉬」로 「립 브러쉬」를 짐작하지는 않는다.
// 검색 앱(apps/search 의 normalizeCategoryName)이 같은 규칙으로 그 카테고리 상품을 본 목록에 넣는다.

export interface ShortcutCategoryNode {
  id: string
  name: string
  handle: string
  category_children?: ShortcutCategoryNode[] | null
}

export interface CategoryShortcut<T extends ShortcutCategoryNode> {
  category: T
  /** 루트부터 이 카테고리까지의 handle 경로 */
  handlePath: string[]
  /** 바로 위 카테고리 이름. 루트면 null */
  parentName: string | null
}

export const MAX_CATEGORY_SHORTCUTS = 3
// 한 글자 검색어("젤")로 진열대를 짐작하지 않는다.
const MIN_QUERY_LENGTH = 2

function normalize(value: string): string {
  return value.toLowerCase().replace(/\s+/g, "")
}

/**
 * 이름이 검색어와 통째로 같은 카테고리를 트리 순서대로 고른다(최대 MAX_CATEGORY_SHORTCUTS 개).
 *
 * @param roots 노출 필터(비활성·회원전용)가 끝난 최상위 트리
 * @param queries 입력한 말과 (있으면) 고쳐 찾은 말. 하나라도 같으면 맞는다
 * @param excludeRootHandles 이 handle 의 최상위 카테고리 아래는 통째로 건너뛴다(브랜드관 — 브랜드 카드가 받는다)
 */
export function matchCategoriesForQuery<T extends ShortcutCategoryNode>(
  roots: T[],
  queries: string[],
  excludeRootHandles: string[]
): CategoryShortcut<T>[] {
  const wanted = new Set(
    queries.map(normalize).filter((q) => q.length >= MIN_QUERY_LENGTH)
  )
  if (wanted.size === 0) return []

  const found: CategoryShortcut<T>[] = []
  // 부모·이름이 모두 같은 카테고리는 카드의 글자가 같아 손님이 가를 수 없다. 첫 번째만 둔다.
  const seenLabels = new Set<string>()

  const visit = (nodes: T[], parentPath: string[], parentName: string | null) => {
    for (const node of nodes) {
      if (found.length >= MAX_CATEGORY_SHORTCUTS) return

      const handlePath = [...parentPath, node.handle]
      if (wanted.has(normalize(node.name))) {
        const label = `${parentName ?? ""}›${node.name}`
        if (!seenLabels.has(label)) {
          seenLabels.add(label)
          found.push({ category: node, handlePath, parentName })
        }
      }
      // 자식도 같은 모양의 노드다. 인터페이스가 자식을 T 로 못 적어(재귀 제네릭) 여기서 한 번 좁힌다 —
      // select-brand-tiles.ts 가 같은 트리를 같은 방식으로 돈다.
      visit((node.category_children ?? []) as T[], handlePath, node.name)
    }
  }

  visit(
    roots.filter((root) => !excludeRootHandles.includes(root.handle)),
    [],
    null
  )
  return found
}
