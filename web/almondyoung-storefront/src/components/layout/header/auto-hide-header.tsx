"use client"

import { cn } from "@/lib/utils"
import { useEffect, useRef, useState } from "react"

/*───────────────────────────
 * 아래로 스크롤하면 헤더를 감추고, 조금만 위로 스크롤하면 다시 보여준다.
 *──────────────────────────*/

// 이 높이 아래에서는 항상 노출 (상단 근처에서 깜빡이는 것 방지)
const ALWAYS_VISIBLE_OFFSET = 80
// 방향 전환으로 인정할 최소 이동량
const DIRECTION_THRESHOLD = 8

export function AutoHideHeader({
  children,
  className,
}: {
  children: React.ReactNode
  className?: string
}) {
  const [hidden, setHidden] = useState(false)
  const [scrolled, setScrolled] = useState(false)
  const headerRef = useRef<HTMLElement>(null)
  const lastY = useRef(0)
  const ticking = useRef(false)

  useEffect(() => {
    lastY.current = window.scrollY
    setScrolled(window.scrollY > ALWAYS_VISIBLE_OFFSET)

    const update = () => {
      ticking.current = false
      const y = window.scrollY
      const delta = y - lastY.current

      setScrolled(y > ALWAYS_VISIBLE_OFFSET)

      if (Math.abs(delta) < DIRECTION_THRESHOLD) return
      lastY.current = y

      if (y <= ALWAYS_VISIBLE_OFFSET) {
        setHidden(false)
        return
      }

      // 카테고리·검색 창이 열려 있으면 헤더만 사라져 창이 혼자 남으므로 감추지 않는다
      const menuOpen = !!headerRef.current?.querySelector('[data-state="open"]')

      setHidden(delta > 0 && !menuOpen)
    }

    const onScroll = () => {
      if (ticking.current) return
      ticking.current = true
      window.requestAnimationFrame(update)
    }

    window.addEventListener("scroll", onScroll, { passive: true })
    return () => window.removeEventListener("scroll", onScroll)
  }, [])

  return (
    <header
      ref={headerRef}
      id="site-header"
      data-scrolled={scrolled || undefined}
      className={cn(
        "group/header transition-[translate,background-color,box-shadow] duration-300 ease-out will-change-transform",
        hidden ? "-translate-y-full" : "translate-y-0",
        "has-[a:focus-visible,button:focus-visible]:translate-y-0",
        className
      )}
    >
      {children}
    </header>
  )
}
