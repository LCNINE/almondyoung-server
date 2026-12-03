export const INTERIOR_TOUR_TYPES = ["lash-pmu", "nail", "hair", "skin"] as const

export type InteriorTourType = (typeof INTERIOR_TOUR_TYPES)[number]

export interface InteriorTour {
  id: string
  name: string
  type: InteriorTourType
  imageUrl: string
  tourUrl: string
  // GLB 가 오면 채운다. 채운 곳은 우리 뷰어로, 빈 곳은 임시로 제작 사이트를 띄운다
  modelUrl?: string
}

// ponytail: 샘플 9곳을 코드에 둔다. 100곳으로 늘어 운영자가 직접 올리게 되면 DB 로 옮긴다
const tour = (
  id: string,
  name: string,
  type: InteriorTourType,
  host: string
): InteriorTour => ({
  id,
  name,
  type,
  imageUrl: `/images/interior/${id}.jpg`,
  tourUrl: `https://${host}.lcnine-2787.chatgpt.site/`,
})

export const INTERIOR_TOURS: InteriorTour[] = [
  tour("nail-atelier", "네일 아틀리에", "nail", "ay-nail-atelier-tour"),
  tour("white-nail", "화이트 네일 아틀리에", "nail", "white-nail-atelier-08"),
  tour(
    "sauge-pmu",
    "세이지 반영구 스튜디오",
    "lash-pmu",
    "sauge-pmu-studio-tour"
  ),
  tour("rose-pmu", "반영구 아틀리에", "lash-pmu", "ay-rose-pmu-atelier"),
  tour(
    "fine-grain-brow",
    "파인그레인 브로우 스튜디오",
    "lash-pmu",
    "ay-fine-grain-brow-studio"
  ),
  tour(
    "arch-pmu",
    "아치 반영구 아틀리에",
    "lash-pmu",
    "ay-arch-pmu-atelier-tour"
  ),
  tour(
    "daybreak-ash",
    "데이브레이크 애쉬 스튜디오",
    "lash-pmu",
    "ay-daybreak-ash-studio"
  ),
  tour("rose-veil", "로즈 베일 아틀리에", "lash-pmu", "ay-rose-veil-pmu"),
  tour(
    "blue-hour-hair",
    "블루아워 헤어 아틀리에",
    "hair",
    "ay-blue-hour-hair-atelier"
  ),
]

export function findInteriorTour(id: string): InteriorTour | undefined {
  return INTERIOR_TOURS.find((item) => item.id === id)
}

export function parseInteriorTourType(
  raw: string | undefined
): InteriorTourType | null {
  return INTERIOR_TOUR_TYPES.find((type) => type === raw) ?? null
}
