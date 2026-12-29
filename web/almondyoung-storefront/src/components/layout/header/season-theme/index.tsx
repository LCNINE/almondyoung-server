import { getPublicSeasonTheme } from "@/lib/api/pim/season-themes"
import type { SeasonTheme } from "@/lib/types/ui/season-theme"
import { HeaderSnow } from "./header-snow"

export async function HeaderSeasonTheme() {
  const theme: SeasonTheme | null = await getPublicSeasonTheme().catch(
    (error) => {
      // 테마는 꾸밈이다. 받지 못하면 기본 헤더를 그린다
      console.error("[HeaderSeasonTheme] Failed to load season theme:", error)
      return null
    }
  )

  if (theme?.kind !== "snow") {
    return null
  }

  return (
    <HeaderSnow
      themeId={theme.id}
      intensity={theme.intensity}
      endsAt={theme.displayEndAt}
    />
  )
}
