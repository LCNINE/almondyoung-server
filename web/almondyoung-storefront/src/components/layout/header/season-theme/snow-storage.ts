const PROGRESS_KEY = "season-snow-progress"
const SLOW_DEVICE_KEY = "season-snow-slow-device"

// 저장소를 막아 둔 브라우저에서는 이어 쌓기만 안 될 뿐 화면은 그대로여야 한다
function read(key: string): string | null {
  try {
    return window.sessionStorage.getItem(key)
  } catch {
    return null
  }
}

function write(key: string, value: string): void {
  try {
    window.sessionStorage.setItem(key, value)
  } catch {}
}

export function parseSnowProgress(raw: string | null, themeId: string): number {
  const [savedId, saved] = raw?.split("|") ?? []
  const progress = Number(saved)

  if (savedId !== themeId || !Number.isFinite(progress)) return 0

  return Math.min(1, Math.max(0, progress))
}

export function loadSnowProgress(themeId: string): number {
  return parseSnowProgress(read(PROGRESS_KEY), themeId)
}

export function saveSnowProgress(themeId: string, progress: number): void {
  write(PROGRESS_KEY, `${themeId}|${progress.toFixed(3)}`)
}

export function isKnownSlowDevice(): boolean {
  return read(SLOW_DEVICE_KEY) === "1"
}

export function rememberSlowDevice(): void {
  write(SLOW_DEVICE_KEY, "1")
}
