import { useEffect, useState } from "react"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { BASIC_COLORS, PrintColorPicker } from "../../color-picker"
import { SizeSection } from "../prop-sections"
import { FontSelect } from "../style-controls"
import { BottomSheet } from "./bottom-sheet"
import { keyboardInset } from "./mobile-layout"
import { SizeControl } from "./size-control"

function useKeyboardInset(active: boolean) {
  const [inset, setInset] = useState(0)

  useEffect(() => {
    const viewport = window.visualViewport
    if (!active || !viewport) return

    const measure = () => setInset(keyboardInset(window.innerHeight, viewport))
    measure()
    viewport.addEventListener("resize", measure)
    viewport.addEventListener("scroll", measure)

    return () => {
      viewport.removeEventListener("resize", measure)
      viewport.removeEventListener("scroll", measure)
      setInset(0)
    }
  }, [active])

  return inset
}

function TextForm({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const { selected, patch, setPropSheet } = editor
  const [draft, setDraft] = useState(selected?.text ?? "")
  const [source, setSource] = useState(selected?.text)

  // 되돌리기·다시하기로 글자가 바뀌면 입력칸도 그 글자로 맞춘다
  if (selected?.text !== source) {
    setSource(selected?.text)
    setDraft(selected?.text ?? "")
  }

  if (!selected) return null

  return (
    <div className="flex flex-col gap-2">
      <textarea
        aria-label={t("textSheet.label")}
        value={draft}
        maxLength={500}
        rows={3}
        autoFocus
        onFocus={(event) => event.currentTarget.select()}
        onChange={(event) => setDraft(event.target.value)}
        className="w-full rounded-[6px] border border-[#e0e1e5] p-3 text-base text-[#20232A]"
      />
      <button
        type="button"
        onClick={() => {
          patch(selected.id, { text: draft })
          setPropSheet(null)
        }}
        className="h-11 rounded-[6px] bg-[#20232A] text-[15px] font-semibold text-white"
      >
        {t("textSheet.apply")}
      </button>
    </div>
  )
}

export function PropertySheet({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor.mobile")
  const { selected, propSheet, setPropSheet, patch, editable } = editor
  const inset = useKeyboardInset(propSheet === "text")
  const [fontOpen, setFontOpen] = useState(false)
  const fontTall = propSheet === "font" && fontOpen
  const label =
    propSheet === "text"
      ? t("textSheet.label")
      : propSheet
        ? t(`selection.${propSheet}`)
        : ""

  return (
    <BottomSheet
      open={!!propSheet && !!selected}
      label={label}
      closeLabel={t("sheetClose")}
      onClose={() => setPropSheet(null)}
      className="relative"
      tall={fontTall}
      style={{ bottom: inset }}
    >
      {selected && propSheet === "text" && (
        <TextForm key={selected.id} editor={editor} />
      )}
      {selected && propSheet === "font" && (
        // 폰트 고르기를 펼쳐도 고른 글자가 위에 보이게 화면의 절반까지만 쓴다
        <div
          className={`relative ${fontTall ? "h-[min(calc(50dvh-60px),calc(100dvh-184px))]" : ""}`}
        >
          <div data-tool-panel className="h-full overflow-y-auto p-4">
            <FontSelect
              bare
              autoOpen
              onOpenChange={setFontOpen}
              target={{
                layers: [selected],
                apply: (value) => patch(selected.id, value),
                disabled: !editable,
                placement: "left",
              }}
            />
          </div>
        </div>
      )}
      {selected && propSheet === "size" && (
        <div className="py-3">
          <SizeControl key={selected.id} editor={editor} layer={selected} />
          {selected.type !== "text" && (
            <SizeSection editor={editor} layer={selected} />
          )}
        </div>
      )}
      {selected && propSheet === "color" && (
        <div className="flex flex-col gap-3 px-4 py-3">
          <div className="grid touch-pan-x auto-cols-[40px] grid-flow-col grid-rows-2 gap-2 overflow-x-auto overscroll-contain pb-1">
            {BASIC_COLORS.map((color) => (
              <button
                key={color}
                type="button"
                aria-label={color}
                aria-pressed={selected.fill.toLowerCase() === color}
                disabled={!editable}
                onClick={() => patch(selected.id, { fill: color })}
                className="size-10 rounded-[6px] border border-[#e0e1e5] aria-pressed:ring-2 aria-pressed:ring-[#20232A] aria-pressed:ring-offset-1"
                style={{ background: color }}
              />
            ))}
          </div>
          <PrintColorPicker
            label={t("colorSheet.more")}
            value={selected.fill}
            disabled={!editable}
            onApply={(fill) => patch(selected.id, { fill })}
          />
        </div>
      )}
    </BottomSheet>
  )
}
