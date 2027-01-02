"use client"

import { usePathname } from "next/navigation"
import type { ReactNode } from "react"
import { isBeautytopFlowPath } from "@/domains/beautytop/flow/flow-path"

export function FooterGate({ children }: { children: ReactNode }) {
  const pathname = usePathname()
  if (isBeautytopFlowPath(pathname)) return null

  return children
}
