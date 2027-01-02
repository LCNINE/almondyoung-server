const seoulParts = new Intl.DateTimeFormat("en-US", {
  timeZone: "Asia/Seoul",
  month: "numeric",
  day: "numeric",
})

export function seoulDay(iso: string): { month: number; day: number } {
  const parts = seoulParts.formatToParts(new Date(iso))
  const part = (type: "month" | "day") => Number(parts.find((p) => p.type === type)?.value)

  return { month: part("month"), day: part("day") }
}

export function periodMonth(period: string): number {
  return Number(period.slice(5, 7))
}
