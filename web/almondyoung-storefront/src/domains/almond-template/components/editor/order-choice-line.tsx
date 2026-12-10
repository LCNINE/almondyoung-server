import type { AlmondEditor } from "../../hooks/use-almond-editor"

// 주문하기 옆에 고른 옵션과 가격을 한 줄로 보여 준다. 값이 없으면 줄도 없다
export function OrderChoiceLine({
  editor,
  className = "",
}: {
  editor: AlmondEditor
  className?: string
}) {
  const { mode, choice } = editor
  const text = [choice?.optionName, choice?.price].filter(Boolean).join(" · ")
  if (mode === "designer" || !text) return null

  return (
    <span
      data-testid="order-choice"
      className={`truncate text-[13px] font-semibold text-[#20232A] ${className}`}
    >
      {text}
    </span>
  )
}
