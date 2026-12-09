import { X } from "lucide-react"
import type { CSSProperties, ReactNode } from "react"

export function BottomSheet({
  open,
  label,
  closeLabel,
  onClose,
  className = "",
  style,
  children,
}: {
  open: boolean
  label: string
  closeLabel: string
  onClose: () => void
  className?: string
  style?: CSSProperties
  children: ReactNode
}) {
  return (
    <section
      data-testid="mobile-sheet"
      aria-label={label}
      style={style}
      hidden={!open}
      inert={!open}
      className={`max-h-[35dvh] shrink-0 overflow-y-auto rounded-t-[16px] border-t border-[#e0e1e5] bg-white [&_input]:text-base [&_textarea]:text-base ${className}`}
    >
      <div className="sticky top-0 z-10 flex items-center justify-between bg-white pl-4">
        <span className="text-[14px] font-semibold text-[#1a1c20]">
          {label}
        </span>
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
