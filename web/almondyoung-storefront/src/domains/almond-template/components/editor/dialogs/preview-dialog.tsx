import { X } from "lucide-react"
import { useTranslations } from "next-intl"
import { Backdrop } from "../../graphic"
import { LayerStack } from "../../layer-stack"
import type { AlmondEditor } from "../../../hooks/use-almond-editor"
import { OrderSteps } from "../order-steps"
import { sideBackground, unfiltered } from "../../../lib/document"
import { previewScale } from "../../../lib/popover-place"

export function PreviewDialog({ editor }: { editor: AlmondEditor }) {
  const t = useTranslations("almondEditor")
  const {
    mode,
    design,
    hasBack,
    previewSide,
    setPreviewSide,
    setPreview,
    exportJson,
    exportSvg,
    exportPng,
    printProof,
    ordering,
    orderDesign,
  } = editor
  const phone = editor.compact
  const mobileBtn = phone ? "min-h-11 flex-1" : ""
  const scale = phone
    ? previewScale(
        { widthMm: design.widthMm, heightMm: design.heightMm },
        { width: window.innerWidth, height: window.innerHeight }
      )
    : Math.min(
        700 / design.widthMm,
        Math.max(200, window.innerHeight - 210) / design.heightMm
      )

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="시안 미리보기"
      className="absolute inset-0 z-20 flex flex-col bg-white"
    >
      <div
        className={
          phone
            ? "flex h-16 items-center justify-between border-b px-3 md:px-6"
            : "flex h-16 items-center justify-between border-b px-6"
        }
      >
        {mode === "designer" ? (
          <strong>
            시안 미리보기 · {previewSide === "front" ? "앞면" : "뒷면"}
          </strong>
        ) : (
          <div className={phone ? "hidden md:flex" : "flex"}>
            <OrderSteps current={2} />
          </div>
        )}
        <div className="flex gap-2">
          <button
            className={`border px-3 py-1 ${previewSide === "front" ? "bg-slate-900 text-white" : ""}`}
            onClick={() => setPreviewSide("front")}
          >
            앞면
          </button>
          {hasBack && (
            <button
              className={`border px-3 py-1 ${previewSide === "back" ? "bg-slate-900 text-white" : ""}`}
              onClick={() => setPreviewSide("back")}
            >
              뒷면
            </button>
          )}
        </div>
        <button
          className="flex h-10 items-center gap-1 rounded border px-4 hover:bg-slate-100"
          onClick={() => setPreview(false)}
        >
          닫기 <X size={20} />
        </button>
      </div>
      <div className="flex min-h-0 flex-1 items-center justify-center overflow-auto bg-slate-100 p-8">
        <svg
          id="almond-proof"
          viewBox={`0 0 ${design.widthMm} ${design.heightMm}`}
          style={{
            width: design.widthMm * scale,
            height: design.heightMm * scale,
          }}
          className="bg-white shadow-xl"
        >
          <Backdrop value={sideBackground(design, previewSide)} />
          <LayerStack
            layers={design[previewSide]}
            backdrop={(filtered) => (
              <Backdrop
                value={
                  filtered
                    ? sideBackground(design, previewSide)
                    : unfiltered(sideBackground(design, previewSide))
                }
              />
            )}
          />
        </svg>
      </div>
      <div
        className={
          phone
            ? "flex flex-col gap-2 border-t p-4 md:flex-row md:items-center md:justify-end md:gap-3"
            : "flex items-center justify-end gap-3 border-t p-4"
        }
      >
        <p className="mr-auto text-xs text-slate-500">
          화면과 실제 인쇄 색상은 다를 수 있습니다. 문구·안전영역·해상도를
          확인하세요.
        </p>
        <div className={phone ? "flex gap-2 md:contents" : "contents"}>
          <button
            className={`${mobileBtn} rounded border px-4 py-2`}
            onClick={exportPng}
          >
            시안 다운로드
          </button>
          {mode === "designer" && (
            <button
              className={`${mobileBtn} rounded border px-4 py-2`}
              onClick={exportSvg}
            >
              시안 SVG 다운로드
            </button>
          )}
          <button
            className={`${mobileBtn} rounded border px-4 py-2`}
            onClick={printProof}
          >
            {mode === "designer" ? "시안출력" : t("customer.printProof")}
          </button>
        </div>
        {mode === "designer" ? (
          <button
            className="rounded bg-slate-900 px-4 py-2 text-white"
            onClick={exportJson}
          >
            편집 JSON 다운로드
          </button>
        ) : (
          <button
            className={`bg-primary ${phone ? "min-h-11 w-full" : ""} rounded-lg px-8 py-3 text-base font-bold text-white disabled:opacity-50`}
            disabled={ordering}
            onClick={orderDesign}
          >
            {ordering ? "시안 저장 중…" : "이 시안으로 주문하기"}
          </button>
        )}
      </div>
    </div>
  )
}
