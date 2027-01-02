import type { SnowScene } from "@packages/season-snow"

/** 헤더 위의 공지 띠까지 눈이 내리도록 그 높이를 함께 잰다 */
export function heightAbove(header: HTMLElement): number {
  let height = 0
  let sibling = header.previousElementSibling

  while (sibling instanceof HTMLElement) {
    height += sibling.offsetHeight
    sibling = sibling.previousElementSibling
  }

  return height
}

/** 화면에 보이는 헤더 요소만 재서 눈이 쌓일 자리를 만든다 */
export function measureSnowScene(header: HTMLElement): SnowScene {
  const origin = header.getBoundingClientRect()
  const above = heightAbove(header)
  const isVisible = (element: HTMLElement) => element.offsetWidth > 0

  const surfaces = Array.from(
    header.querySelectorAll<HTMLElement>("[data-snow-depth]")
  )
    .filter(isVisible)
    .map((element) => {
      const rect = element.getBoundingClientRect()
      const inset = Number(element.dataset.snowInset ?? 0)

      return {
        x: rect.left - origin.left + inset,
        y: rect.top - origin.top + above,
        width: rect.width - inset * 2,
        depth: Number(element.dataset.snowDepth),
      }
    })

  const logo = Array.from(
    header.querySelectorAll<HTMLElement>("[data-snow-logo]")
  ).find(isVisible)
  const logoRect = logo?.getBoundingClientRect()

  return {
    width: origin.width,
    height: origin.height + above,
    surfaces,
    logo: logoRect && {
      x: logoRect.left - origin.left,
      y: logoRect.top - origin.top + above,
      width: logoRect.width,
    },
  }
}
