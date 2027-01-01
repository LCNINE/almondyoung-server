import "server-only"

import type { SeasonThemeDto } from "@/lib/types/dto/season-theme"
import { api } from "../api"

/** 켜져 있고 기간 안인 시즌 테마. 기간이 겹칠 수 없어 많아야 하나다 */
export async function getPublicSeasonTheme(): Promise<SeasonThemeDto | null> {
  const [theme] = await api<SeasonThemeDto[]>("pim", "/season-themes/public", {
    method: "GET",
    withAuth: false,
    next: { tags: ["season-themes"], revalidate: 60 },
  })

  return theme ?? null
}
