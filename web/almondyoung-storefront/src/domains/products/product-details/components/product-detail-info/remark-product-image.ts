import {
  PRODUCT_IMAGE_DIRECTIVE_NAME,
  readProductImage,
} from "@packages/product-description/directive"

type MarkdownNode = {
  type?: string
  name?: string
  attributes?: Record<string, unknown> | null
  children?: MarkdownNode[]
  url?: string
  alt?: string
  value?: string
}

/**
 * `::product-image{fileId=... alt=...}` 디렉티브를 일반 마크다운 이미지 노드로 바꾼다.
 */
export function remarkProductImageDirective(
  resolveUrl: (fileId: string) => string
) {
  return () => (tree: MarkdownNode) => {
    const walk = (node: MarkdownNode) => {
      const children = node.children
      if (!children) return

      children.forEach((child, index) => {
        const isDirective =
          child.type === "leafDirective" ||
          child.type === "textDirective" ||
          child.type === "containerDirective"

        if (isDirective && child.name === PRODUCT_IMAGE_DIRECTIVE_NAME) {
          const image = readProductImage(child)
          // 깨진 디렉티브는 조용히 제거 — 스토어프론트엔 진단 UI 불필요
          children[index] = image
            ? { type: "image", url: resolveUrl(image.fileId), alt: image.alt }
            : { type: "text", value: "" }
        }

        walk(children[index])
      })
    }

    walk(tree)
  }
}
