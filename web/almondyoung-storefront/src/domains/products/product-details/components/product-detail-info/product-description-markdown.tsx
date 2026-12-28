"use client"

import Image from "next/image"
import { useState } from "react"
import ReactMarkdown, { type Components } from "react-markdown"
import remarkDirective from "remark-directive"
import remarkGfm from "remark-gfm"
import { toInlineMarkdown } from "@packages/product-description/description-layout"
import { readProductImage } from "@packages/product-description/directive"
import { cn } from "@lib/utils"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { Badge } from "@/components/ui/badge"
import { parseHashtagParagraph } from "./hashtag-paragraph"
import { remarkProductImageDirective } from "./remark-product-image"
import "./product-description-markdown.css"

/** 프롬프트 형식이 고정한 주의사항 제목. 이 제목 아래 목록만 눈에 띄는 카드로 그린다. */
const CAUTION_HEADING = "사용 시 주의사항"

const plugins = [
  remarkGfm,
  remarkDirective,
  remarkProductImageDirective(getThumbnailUrl),
]

type MarkdownProps = {
  markdown: string
  /** 이미지 지시자에 alt 가 없을 때 쓸 대체 텍스트 (보통 상품명) */
  imageAltFallback?: string
}

export function ProductDescriptionMarkdown({
  markdown,
  imageAltFallback,
  part = false,
}: MarkdownProps & { part?: boolean }) {
  return (
    <div className={cn("pd-markdown prose max-w-none", part && "pd-part")}>
      <ReactMarkdown
        remarkPlugins={plugins}
        components={createComponents(imageAltFallback)}
      >
        {markdown}
      </ReactMarkdown>
    </div>
  )
}

export function ProductDescriptionInline({
  markdown,
  imageAltFallback,
}: MarkdownProps) {
  return (
    <ReactMarkdown
      remarkPlugins={plugins}
      components={{
        ...createComponents(imageAltFallback),
        h1: ({ children }) => <>{children}</>,
        p: ({ children }) => <>{children}</>,
      }}
    >
      {toInlineMarkdown(markdown)}
    </ReactMarkdown>
  )
}

const createComponents = (imageAltFallback?: string): Components => ({
  img: ({ src, alt }) =>
    typeof src === "string" && src ? (
      <DescriptionImage src={src} alt={alt || imageAltFallback || ""} />
    ) : null,
  h2: ({ node, children }) => {
    const text = node?.children
      .map((c) => (c.type === "text" ? c.value : ""))
      .join("")
      .trim()

    return (
      <h2 className={text === CAUTION_HEADING ? "pd-caution" : undefined}>
        {children}
      </h2>
    )
  },
  p: ({ node, children }) => {
    const text = node?.children.every((c) => c.type === "text")
      ? node.children.map((c) => (c.type === "text" ? c.value : "")).join("")
      : ""
    const tags = parseHashtagParagraph(text)

    if (!tags) return <p>{children}</p>

    return (
      <div className="not-prose mt-6 flex flex-wrap gap-1.5">
        {tags.map((tag) => (
          <Badge
            key={tag}
            variant="secondary"
            className="font-normal text-gray-500"
          >
            {tag}
          </Badge>
        ))}
      </div>
    )
  },
})

export function DescriptionImage({
  src,
  alt,
  loading = "lazy",
}: {
  src: string
  alt: string
  loading?: "lazy" | "eager"
}) {
  const [unoptimized, setUnoptimized] = useState(false)
  const own = readProductImage({ type: "image", url: src })

  return (
    <Image
      src={own ? getThumbnailUrl(own.fileId) : src}
      alt={alt}
      className="h-auto w-full object-contain"
      loading={loading}
      width={860}
      height={860}
      sizes="(max-width: 768px) 100vw, 860px"
      unoptimized={unoptimized}
      onError={() => setUnoptimized(true)}
    />
  )
}
