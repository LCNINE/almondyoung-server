import {
  ArrowUp,
  Check,
  Copy,
  Droplet,
  Lock,
  LockOpen,
  Pencil,
  Ruler,
  Trash2,
  Type,
  type LucideIcon,
} from "lucide-react"
import { useRef } from "react"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import {
  editActionFor,
  selectionActions,
  type SelectionAction,
} from "./mobile-layout"

const ICONS: Record<SelectionAction, LucideIcon> = {
  done: Check,
  edit: Pencil,
  font: Type,
  size: Ruler,
  color: Droplet,
  copy: Copy,
  forward: ArrowUp,
  delete: Trash2,
  unlock: LockOpen,
}

const SHEET_OF: Partial<Record<SelectionAction, string>> = {
  edit: "text",
  font: "font",
  size: "size",
  color: "color",
}

export function SelectionBar({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const {
    mode,
    selected,
    group,
    patch,
    propSheet,
    setPropSheet,
    setSelectedId,
    duplicateSelected,
    setOrder,
    removeSelected,
    removeGroup,
    startCrop,
    imageFile,
  } = editor
  const photo = useRef<HTMLInputElement>(null)
  const actions = selectionActions(selected, group.length, mode, group)

  const run: Record<SelectionAction, () => void> = {
    done: () => setSelectedId(null),
    edit: () => {
      const kind = selected ? editActionFor(selected) : null
      if (kind === "text") setPropSheet("text")
      if (kind === "crop") startCrop()
      if (kind === "photo") photo.current?.click()
    },
    font: () => setPropSheet("font"),
    size: () => setPropSheet("size"),
    color: () => setPropSheet("color"),
    copy: duplicateSelected,
    forward: () => setOrder("up"),
    delete: () => (group.length > 1 ? removeGroup() : removeSelected()),
    unlock: () => selected && patch(selected.id, { locked: false }),
  }

  return (
    <nav
      data-testid="selection-bar"
      aria-label={t("selection.label")}
      className="flex h-16 shrink-0 touch-pan-x overflow-x-auto overflow-y-hidden overscroll-contain border-t border-[#e0e1e5] bg-white"
    >
      {actions.map((action) => {
        const Icon = ICONS[action]
        const label = t(`selection.${action}`)
        const on = !!propSheet && SHEET_OF[action] === propSheet

        return (
          <button
            key={action}
            type="button"
            aria-label={label}
            aria-pressed={on}
            onClick={run[action]}
            className="flex h-16 w-[60px] shrink-0 flex-col items-center justify-center gap-y-1"
          >
            <span
              className={`flex size-8 items-center justify-center rounded-[6px] ${on ? "bg-[#20232A]" : ""}`}
            >
              <Icon
                size={22}
                strokeWidth={1.6}
                className={on ? "text-white" : "text-[#20232A]"}
              />
            </span>
            <span className="text-[12px] leading-none font-semibold whitespace-nowrap text-[#4E5255]">
              {label}
            </span>
          </button>
        )
      })}
      {selected && group.length < 2 && actions.length < 3 && (
        <p className="flex min-w-0 items-center gap-1.5 px-2 text-[13px] font-semibold text-[#4E5255]">
          <Lock size={16} className="shrink-0" />
          {t(
            actions.includes("unlock")
              ? "selection.lockedHint"
              : "selection.fixedHint"
          )}
        </p>
      )}
      <input
        ref={photo}
        type="file"
        hidden
        accept="image/png,image/jpeg,image/webp"
        onChange={(event) => {
          const file = event.target.files?.[0]
          event.target.value = ""
          if (file) void imageFile(file, "frame")
        }}
      />
    </nav>
  )
}
