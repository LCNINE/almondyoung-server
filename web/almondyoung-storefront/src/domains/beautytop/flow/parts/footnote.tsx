import type { ReactNode } from "react"

export function Footnote({ children }: { children: ReactNode }) {
  return (
    <div className="mt-auto pb-6">
      <p className="m-0 px-6 pt-4 text-[13px] leading-5 text-[#4e5968]">
        {children}
      </p>
    </div>
  )
}
