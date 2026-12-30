// packages/event-contracts/streams/interior.stream.ts 의 값과 같아야 한다
export const INTERIOR_QUOTE_LIKES = [
  "MOOD",
  "COLOR",
  "LIGHT",
  "COUNTER",
  "LAYOUT",
] as const
export const INTERIOR_QUOTE_TIMINGS = [
  "NOW",
  "IN_2_MONTHS",
  "AFTER_3_MONTHS",
  "UNKNOWN",
] as const
export const INTERIOR_QUOTE_BUDGETS = [
  "UNDER_10M",
  "10M_30M",
  "30M_50M",
  "OVER_50M",
  "UNDECIDED",
] as const

export type InteriorQuoteLike = (typeof INTERIOR_QUOTE_LIKES)[number]
export type InteriorQuoteTiming = (typeof INTERIOR_QUOTE_TIMINGS)[number]
export type InteriorQuoteBudget = (typeof INTERIOR_QUOTE_BUDGETS)[number]
export type InteriorQuoteFileKind = "reference" | "lease" | "site" | "plan"

export interface InteriorQuoteRequestDto {
  id: string
  tourIds: string[]
  likes: InteriorQuoteLike[]
  region: string
  areaM2?: number
  timing: InteriorQuoteTiming
  budget: InteriorQuoteBudget
  note?: string
  name: string
  phone: string
  files: { fileId: string; kind: InteriorQuoteFileKind }[]
  consent: true
}
