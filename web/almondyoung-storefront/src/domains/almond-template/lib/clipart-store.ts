import type { Layer } from "./document"

// 클립아트 그림 묶음은 약 1.9MB 다. graphic.tsx 가 바로 import 하면 시안 코드를 조금이라도 쓰는
// 모든 상품·장바구니 화면이 통째로 받으므로, 클립아트가 든 시안을 그릴 때만 받는다.
type ClipartData = Record<string, string>

let data: ClipartData | undefined
let request: Promise<void> | undefined
const listeners = new Set<() => void>()

export const clipartData = () => data

export function registerClipart(value: ClipartData) {
  data = value
  listeners.forEach((listener) => listener())
}

export function subscribeClipart(listener: () => void) {
  listeners.add(listener)

  return () => {
    listeners.delete(listener)
  }
}

export function loadClipart(): Promise<void> {
  if (data) return Promise.resolve()

  request ??= import("./clipart-data").then(
    ({ CLIPART_DATA }) => registerClipart(CLIPART_DATA),
    (error) => {
      request = undefined
      throw error
    }
  )

  return request
}

// 문자열로 한 번에 그리는 곳(인쇄·병합)은 다시 그릴 기회가 없다. 그리기 전에 기다리고,
// 받지 못하면 그림이 빠진 파일을 만들지 않도록 그대로 실패시킨다.
export async function ensureClipartFor(layers: readonly Layer[]) {
  if (layers.some((layer) => layer.type === "clipart")) await loadClipart()
}
