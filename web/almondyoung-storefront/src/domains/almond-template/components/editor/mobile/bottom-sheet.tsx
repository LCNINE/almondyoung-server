import { X } from "lucide-react"
import { useEffect, useRef, type CSSProperties, type ReactNode } from "react"

function useSheetFocus(open: boolean) {
  const sheetRef = useRef<HTMLElement>(null)
  const headingRef = useRef<HTMLHeadingElement>(null)
  const openerRef = useRef<HTMLElement | null>(null)

  useEffect(() => {
    const sheet = sheetRef.current
    if (!sheet) return

    if (open) {
      const active = document.activeElement
      openerRef.current =
        active instanceof HTMLElement && !sheet.contains(active) ? active : null
      headingRef.current?.focus({ preventScroll: true })

      return
    }

    const opener = openerRef.current
    openerRef.current = null
    const active = document.activeElement
    // 사용자가 다른 곳으로 옮긴 초점은 건드리지 않는다
    const lost = !active || active === document.body || sheet.contains(active)
    if (opener?.isConnected && lost) opener.focus({ preventScroll: true })
  }, [open])

  return { sheetRef, headingRef }
}

export function BottomSheet({
  open,
  label,
  closeLabel,
  onClose,
  className = "",
  tall = false,
  style,
  children,
}: {
  open: boolean
  label: string
  closeLabel: string
  onClose: () => void
  className?: string
  tall?: boolean
  style?: CSSProperties
  children: ReactNode
}) {
  const { sheetRef, headingRef } = useSheetFocus(open)

  return (
    <section
      ref={sheetRef}
      data-testid="mobile-sheet"
      aria-label={label}
      style={style}
      hidden={!open}
      inert={!open}
      className={`${tall ? "" : "max-h-[35dvh]"} shrink-0 overflow-y-auto rounded-t-[16px] border-t border-[#e0e1e5] bg-white [&_input]:text-base [&_textarea]:text-base ${className}`}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between bg-white pl-4">
        <h2
          ref={headingRef}
          tabIndex={-1}
          className="text-[14px] font-semibold text-[#1a1c20] outline-none"
        >
          {label}
        </h2>
        <button
          type="button"
          aria-label={closeLabel}
          onClick={onClose}
          className="flex size-11 items-center justify-center text-[#555d6d]"
        >
          <X size={20} />
        </button>
      </div>
      <div className="px-4 pb-4">{children}</div>
    </section>
  )
}
