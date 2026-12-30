import type {
  InteriorQuoteBudget,
  InteriorQuoteFileKind,
  InteriorQuoteLike,
  InteriorQuoteRequestDto,
  InteriorQuoteTiming,
} from "@/lib/types/dto/interior-quote"

export const QUOTE_STEPS = 5
export const MAX_REFERENCES = 3
export const MAX_FILE_BYTES = 200 * 1024 * 1024

// core 는 신청 하나에 자료를 30개까지 받는다
export const MAX_FILES: Record<InteriorQuoteFileKind, number> = {
  reference: MAX_REFERENCES,
  lease: 5,
  site: 15,
  plan: 5,
}

const M2_PER_PYEONG = 3.3058
const PHONE_PATTERN = /^0\d{1,2}-?\d{3,4}-?\d{4}$/

const IMAGE_TYPES = ["image/jpeg", "image/png", "image/webp"]
const HEIC_TYPES = ["image/heic", "image/heif"]
const VIDEO_TYPES = ["video/mp4", "video/quicktime", "video/webm"]

const typesOf = (kind: InteriorQuoteFileKind): string[] => {
  if (kind === "reference") return IMAGE_TYPES
  if (kind === "site") return [...IMAGE_TYPES, ...VIDEO_TYPES]

  return [...IMAGE_TYPES, "application/pdf"]
}

// HEIC 를 빼 두면 아이폰이 고른 사진을 JPG 로 바꿔 준다. 그래도 HEIC 로 온 것은 받는다
export const acceptOf = (kind: InteriorQuoteFileKind) => typesOf(kind).join(",")

export function quoteFileProblem(
  kind: InteriorQuoteFileKind,
  file: { type: string; size: number }
): "type" | "size" | null {
  if (![...typesOf(kind), ...HEIC_TYPES].includes(file.type)) return "type"

  return file.size > MAX_FILE_BYTES ? "size" : null
}

export type AreaUnit = "pyeong" | "m2"

export interface QuoteFile {
  key: string
  kind: InteriorQuoteFileKind
  name: string
  previewUrl?: string
  // 다 올라가기 전에는 없다
  fileId?: string
}

export interface QuoteDraft {
  id: string
  tourIds: string[]
  likes: InteriorQuoteLike[]
  region: string
  area: string
  unit: AreaUnit
  timing: InteriorQuoteTiming | null
  budget: InteriorQuoteBudget | null
  note: string
  name: string
  phone: string
  consent: boolean
  files: QuoteFile[]
}

export const filesOf = (draft: QuoteDraft, kind: InteriorQuoteFileKind) =>
  draft.files.filter((file) => file.kind === kind)

export const referenceCount = (draft: QuoteDraft) =>
  draft.tourIds.length + filesOf(draft, "reference").length

const positive = (area: string): number | null => {
  const value = Number(area)

  return Number.isFinite(value) && value > 0 ? value : null
}

export function toM2(area: string, unit: AreaUnit): number | null {
  const value = positive(area)

  if (value === null) return null

  return Math.round((unit === "m2" ? value : value * M2_PER_PYEONG) * 100) / 100
}

// 적은 값을 다른 단위로 바꿔 보여 준다
export function convertedArea(area: string, unit: AreaUnit): number | null {
  const value = positive(area)

  if (value === null) return null

  return unit === "pyeong"
    ? Math.round(value * M2_PER_PYEONG)
    : Math.round((value / M2_PER_PYEONG) * 10) / 10
}

export function isStepReady(draft: QuoteDraft, step: number): boolean {
  const areaM2 = toM2(draft.area, draft.unit)

  switch (step) {
    case 1:
      return referenceCount(draft) > 0
    case 2:
      return (
        draft.region.trim() !== "" &&
        (areaM2 === null
          ? filesOf(draft, "lease").length > 0
          : areaM2 >= 1 && areaM2 <= 10_000)
      )
    case 3:
      return (
        filesOf(draft, "site").length > 0 || filesOf(draft, "plan").length > 0
      )
    case 4:
      return draft.timing !== null && draft.budget !== null
    case 5:
      return (
        draft.name.trim() !== "" &&
        PHONE_PATTERN.test(draft.phone.trim()) &&
        draft.consent
      )
    default:
      return true
  }
}

export const isUploading = (draft: QuoteDraft) =>
  draft.files.some((file) => !file.fileId)

export function toQuoteRequest(
  draft: QuoteDraft
): InteriorQuoteRequestDto | null {
  if (!draft.timing || !draft.budget || !draft.consent) return null

  return {
    id: draft.id,
    tourIds: draft.tourIds,
    likes: draft.likes,
    region: draft.region.trim(),
    areaM2: toM2(draft.area, draft.unit) ?? undefined,
    timing: draft.timing,
    budget: draft.budget,
    note: draft.note.trim() || undefined,
    name: draft.name.trim(),
    phone: draft.phone.trim(),
    files: draft.files.flatMap(({ fileId, kind }) =>
      fileId ? [{ fileId, kind }] : []
    ),
    consent: true,
  }
}
