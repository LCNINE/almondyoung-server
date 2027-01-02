import type { ReactNode } from "react"

export function FlowTitle({
  title,
  sub,
}: {
  title: ReactNode
  sub?: ReactNode
}) {
  return (
    <div className="flex flex-col gap-[10px] px-6 pt-3">
      <h1 className="m-0 text-[26px] leading-9 font-bold">{title}</h1>
      {sub && <p className="m-0 text-[16px] leading-6 text-[#4e5968]">{sub}</p>}
    </div>
  )
}
