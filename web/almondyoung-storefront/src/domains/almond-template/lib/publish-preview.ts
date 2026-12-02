// 어드민은 쇼핑몰과 같은 루트 도메인의 admin 하위 도메인이다. Lambda 환경변수 4KB 한도 때문에 따로 두지 않고
// 도메인 변수에서 만든다. 로컬처럼 주소가 다르면 NEXT_PUBLIC_ADMIN_ORIGIN 으로 덮어쓴다
export function adminOriginOf(env: {
  NEXT_PUBLIC_ADMIN_ORIGIN?: string
  NEXT_PUBLIC_BACKEND_DOMAIN?: string
}): string {
  if (env.NEXT_PUBLIC_ADMIN_ORIGIN) return env.NEXT_PUBLIC_ADMIN_ORIGIN
  if (!env.NEXT_PUBLIC_BACKEND_DOMAIN) return ""

  return `https://admin.${env.NEXT_PUBLIC_BACKEND_DOMAIN}`
}

export const PREVIEW_READY = "almond-publish-preview:ready"
export const PREVIEW_DRAFT = "almond-publish-preview:draft"

export type PreviewDraft = {
  name: string
  priceFrom: number | null
  shippingFee: number | null
  options: { group: string; values: string[] }[]
  description: string
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value)

const hasExactKeys = (value: Record<string, unknown>, keys: string[]) => {
  const own = Object.keys(value)

  return own.length === keys.length && keys.every((key) => key in value)
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

// 주소의 template 값은 그대로 ugc 경로에 붙으므로 UUID 가 아니면 부르지 않는다
export const isTemplateId = (value: string) => UUID.test(value)

const isAmount = (value: unknown): value is number | null =>
  value === null || (typeof value === "number" && Number.isFinite(value))

const readOption = (value: unknown) => {
  if (!isRecord(value) || !hasExactKeys(value, ["group", "values"])) return null
  if (typeof value.group !== "string") return null
  if (!Array.isArray(value.values)) return null

  const values = value.values.filter((v): v is string => typeof v === "string")
  if (values.length !== value.values.length) return null

  return { group: value.group, values }
}

const DRAFT_KEYS = [
  "name",
  "priceFrom",
  "shippingFee",
  "options",
  "description",
]

// 어드민 창이 보낸 게시 초안만 받는다. 다른 출처이거나 모양이 하나라도 다르면 버린다
export function readPreviewDraft(
  event: { origin: string; data: unknown },
  allowedOrigin: string
): PreviewDraft | null {
  if (!allowedOrigin || event.origin !== allowedOrigin) return null
  if (!isRecord(event.data) || event.data.type !== PREVIEW_DRAFT) return null
  if (!hasExactKeys(event.data, ["type", "draft"])) return null

  const draft = event.data.draft
  if (!isRecord(draft)) return null
  if (!hasExactKeys(draft, DRAFT_KEYS)) return null

  const { name, priceFrom, shippingFee, options, description } = draft
  if (typeof name !== "string" || typeof description !== "string") return null
  if (!isAmount(priceFrom) || !isAmount(shippingFee)) return null
  if (!Array.isArray(options)) return null

  const groups = options.map(readOption)
  if (groups.some((group) => group === null)) return null

  return {
    name,
    priceFrom,
    shippingFee,
    options: groups.filter((group) => group !== null),
    description,
  }
}
