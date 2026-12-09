export const EDIT_KEYS = [
  "product",
  "variant",
  "size",
  "template",
  "saved",
] as const

// 편집 화면 주소에서 임시 저장 키를 이루는 값만 다시 조립한다
export function editQuery(search: string): string {
  const source = new URLSearchParams(search)
  const next = new URLSearchParams()

  for (const key of EDIT_KEYS) {
    const value = source.get(key)
    if (value) next.set(key, value)
  }

  return next.toString()
}

export function resumeHref(almondEdit: string | null): string | undefined {
  if (!almondEdit) return undefined

  const query = editQuery(almondEdit)
  if (!new URLSearchParams(query).get("product")) return undefined

  return `/almond-template/edit?${query}&resume=1`
}

export const CUSTOMER_SAVE_FAILURE =
  "저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
// 새 이름으로 저장하는 쪽은 돌아와서 자동으로 덮어쓰면 안 되므로 실패 이름을 따로 둔다
export const CUSTOMER_SAVE_AS_FAILURE =
  "내 디자인에 저장하지 못했습니다. 잠시 후 다시 시도해 주세요."
export const ORDER_FAILURE =
  "주문용 시안을 저장하지 못했습니다. 잠시 후 다시 시도해 주세요."

export type AfterLogin = "save" | "saveAs" | "order"

// 로그인 뒤에 이어서 해야 하는 일은 저장(덮어쓰기)·새 이름 저장·주문뿐이다
export function afterOfFailure(failure: string | null): AfterLogin | null {
  if (failure === CUSTOMER_SAVE_FAILURE) return "save"
  if (failure === CUSTOMER_SAVE_AS_FAILURE) return "saveAs"
  if (failure === ORDER_FAILURE) return "order"

  return null
}

// 로그인을 마치고 돌아올 경로. 임시본을 이어 열도록 resume=1 을 붙이고 하려던 일을 after 로 남긴다
export function loginReturnUrl(href: string, after: AfterLogin | null) {
  const url = new URL(href)

  url.searchParams.delete("resume")
  url.searchParams.delete("after")
  url.searchParams.set("resume", "1")
  if (after) url.searchParams.set("after", after)

  return url.pathname + url.search
}

export const navigateTo = (url: string) => window.location.assign(url)
