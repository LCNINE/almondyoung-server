type Size = { width: number; height: number }

// 팝업이 화면 밖으로 나가지 않게 위치를 안으로 당긴다. 위 경계가 아래 경계보다 우선한다
export function clampToViewport(
  at: { left: number; top: number },
  size: Size,
  viewport: Size,
  gap = 8
): { left: number; top: number } {
  const maxLeft =
    viewport.width - Math.min(size.width, viewport.width * 0.95) - gap
  const maxTop = viewport.height - size.height - gap

  return {
    left: Math.max(gap, Math.min(at.left, maxLeft)),
    top: Math.max(gap, Math.min(at.top, maxTop)),
  }
}

// 미리보기 시안의 mm 당 화면 픽셀. 폰에서는 화면 폭에 맞춘다
export function previewScale(
  paper: { widthMm: number; heightMm: number },
  viewport: Size
): number {
  const reserved = viewport.width < 768 ? 280 : 210

  return Math.min(
    Math.min(700, viewport.width - 32) / paper.widthMm,
    Math.max(200, viewport.height - reserved) / paper.heightMm
  )
}
