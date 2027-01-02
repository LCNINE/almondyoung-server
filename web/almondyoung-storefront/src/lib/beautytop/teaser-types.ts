export type TeaserShop = { id: number; name: string; sido: string; gugun: string; dong?: string; category: string }

export type TeaserScopeFilters = { sido?: string; gugun?: string; category?: string }

export type TeaserSummary = {
  scopes: Array<{ label: string; total: number; filters: TeaserScopeFilters }>
  metrics: { ahead: number; behind: number; even: number; pricePosition: number; unknown: number }
}
