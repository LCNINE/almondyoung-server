import { Minus, Plus } from "lucide-react"
import { useState } from "react"
import { useTranslations } from "next-intl"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import type { Layer } from "../../../lib/document"
import { MIN_LAYER_MM } from "../../../lib/layer"

const round = (value: number, digits = 1) =>
  Math.round(value * 10 ** digits) / 10 ** digits

export function scaledBox(base: Layer, percent: number) {
  const ratio = Math.max(
    percent / 100,
    MIN_LAYER_MM / Math.min(base.width, base.height)
  )
  const width = round(base.width * ratio)
  const height = round(base.height * ratio)

  return {
    x: round(base.x + (base.width - width) / 2),
    y: round(base.y + (base.height - height) / 2),
    width,
    height,
    ...(base.fontSize === undefined
      ? {}
      : { fontSize: round(base.fontSize * ratio, 2) }),
  }
}

function Stepper({
  label,
  value,
  min,
  max,
  step,
  disabled,
  onValue,
  editor,
}: {
  label: string
  value: number
  min: number
  max: number
  step: number
  disabled: boolean
  onValue: (value: number) => void
  editor: AlmondEditor
}) {
  const t = useTranslations("almondEditor.mobile.sizeSheet")
  const clamp = (next: number) => Math.max(min, Math.min(max, round(next)))

  return (
    <div className="flex items-center gap-3">
      <button
        type="button"
        aria-label={t("smaller")}
        disabled={disabled || value <= min}
        onClick={() => onValue(clamp(value - step))}
        className="flex size-11 shrink-0 items-center justify-center rounded-full border border-[#d9d9d9] text-[#20232A] disabled:opacity-30"
      >
        <Minus size={20} />
      </button>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step / 5}
        value={Math.min(max, Math.max(min, value))}
        disabled={disabled}
        onPointerDown={editor.startGesture}
        onPointerUp={editor.endGesture}
        onPointerCancel={editor.endGesture}
        onChange={(event) => onValue(clamp(Number(event.target.value)))}
        className="h-11 min-w-0 flex-1 touch-pan-y accent-[#20232A]"
      />
      <button
        type="button"
        aria-label={t("bigger")}
        disabled={disabled || value >= max}
        onClick={() => onValue(clamp(value + step))}
        className="flex size-11 shrink-0 items-center justify-center rounded-full border border-[#d9d9d9] text-[#20232A] disabled:opacity-30"
      >
        <Plus size={20} />
      </button>
    </div>
  )
}

export function SizeControl({
  editor,
  layer,
}: {
  editor: AlmondEditor
  layer: Layer
}) {
  const t = useTranslations("almondEditor.mobile.sizeSheet")
  const { patch, editable } = editor
  const [base] = useState(layer)
  const percent = round((layer.width / base.width) * 100, 0)

  if (layer.type === "text") {
    const fontSize = layer.fontSize ?? 10

    return (
      <div className="flex flex-col gap-2 px-4">
        <p className="text-[13px] text-[#70777F]">
          {t("fontSize", { value: round(fontSize) })}
        </p>
        <Stepper
          label={t("fontSizeLabel")}
          value={round(fontSize)}
          min={2}
          max={Math.max(60, round(fontSize))}
          step={1}
          disabled={!editable}
          editor={editor}
          onValue={(next) => patch(layer.id, { fontSize: next })}
        />
      </div>
    )
  }

  return (
    <div className="flex flex-col gap-2 px-4">
      <p className="text-[13px] text-[#70777F]">
        {t("box", {
          percent,
          width: round(layer.width),
          height: round(layer.height),
        })}
      </p>
      <Stepper
        label={t("boxLabel")}
        value={percent}
        min={10}
        max={Math.max(300, percent)}
        step={10}
        disabled={!editable}
        editor={editor}
        onValue={(next) => patch(layer.id, scaledBox(base, next))}
      />
    </div>
  )
}
