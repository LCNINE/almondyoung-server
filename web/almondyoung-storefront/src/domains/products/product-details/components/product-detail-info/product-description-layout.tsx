"use client"

import { type ReactElement, useMemo } from "react"
import {
  type DescriptionBlock,
  type DescriptionContent,
  toDescriptionBlocks,
} from "@packages/product-description/description-layout"
import type { ProductImageReference } from "@packages/product-description/directive"
import { getThumbnailUrl } from "@/lib/utils/get-thumbnail-url"
import { parseProductDescription } from "./parse-product-description"
import {
  DescriptionImage,
  ProductDescriptionInline,
  ProductDescriptionMarkdown,
} from "./product-description-markdown"

const GALLERY_PHOTOS = 3

export function ProductDescriptionLayout({
  markdown,
  imageAltFallback,
  primaryImage = null,
}: {
  markdown: string
  imageAltFallback?: string
  primaryImage?: string | null
}) {
  const blocks = useMemo(
    () =>
      toDescriptionBlocks(
        markdown,
        parseProductDescription,
        primaryImage ? { fileId: primaryImage, alt: "" } : null
      ),
    [markdown, primaryImage]
  )

  if (blocks[0].kind !== "hero") {
    return (
      <>
        {blocks[0].kind === "gallery" ? (
          <div className="pd-layout pd-lead">
            <Photos
              images={blocks[0].images}
              imageAltFallback={imageAltFallback}
              loading="eager"
            />
          </div>
        ) : null}
        {blocks.map((block, index) =>
          block.kind === "plain" ? (
            <ProductDescriptionMarkdown
              key={index}
              markdown={block.markdown}
              imageAltFallback={imageAltFallback}
            />
          ) : null
        )}
      </>
    )
  }

  return (
    <div className="pd-layout">
      {blocks.map((block, index) => (
        <Block key={index} block={block} imageAltFallback={imageAltFallback} />
      ))}
    </div>
  )
}

function Block({
  block,
  imageAltFallback,
}: {
  block: DescriptionBlock
  imageAltFallback?: string
}): ReactElement {
  switch (block.kind) {
    case "hero":
      return (
        <header className="pd-hero">
          <h1>
            <Title title={block.title} emphasis={block.emphasis} />
          </h1>
          {block.hook === null ? null : (
            <blockquote>
              <ProductDescriptionInline markdown={block.hook} />
            </blockquote>
          )}
          {block.image ? (
            <Photos
              images={[block.image]}
              imageAltFallback={imageAltFallback}
              loading="eager"
            />
          ) : null}
        </header>
      )
    case "section":
      return (
        <section>
          <Heading value={block.heading} />
          {block.markdown ? (
            <ProductDescriptionMarkdown
              markdown={block.markdown}
              imageAltFallback={imageAltFallback}
              part
            />
          ) : null}
        </section>
      )
    case "points":
      return (
        <section>
          <Heading value={block.heading} />
          <ul role="list" className="pd-points">
            {block.items.map((item, index) => (
              <li key={index}>
                <span className="pd-point-title">
                  <ProductDescriptionInline markdown={item.title} />
                </span>
                {item.text ? (
                  <span className="pd-point-text">
                    <ProductDescriptionInline markdown={item.text} />
                  </span>
                ) : null}
              </li>
            ))}
          </ul>
        </section>
      )
    case "feature":
      return (
        <section className="pd-feature">
          <h3>
            <Title title={block.title} emphasis={block.emphasis} />
          </h3>
          <Content
            content={block.content}
            imageAltFallback={imageAltFallback}
          />
        </section>
      )
    case "steps":
      return (
        <section className="pd-steps">
          <Heading value={block.heading} />
          <Content
            content={block.content}
            imageAltFallback={imageAltFallback}
          />
        </section>
      )
    case "gallery":
      return (
        <Photos images={block.images} imageAltFallback={imageAltFallback} />
      )
    case "folded":
      return (
        <details className="pd-fold">
          <summary>
            <h2>
              <ProductDescriptionInline markdown={block.heading} />
            </h2>
          </summary>
          {block.markdown ? (
            <ProductDescriptionMarkdown
              markdown={block.markdown}
              imageAltFallback={imageAltFallback}
              part
            />
          ) : null}
          {block.questions.map(({ question, answer }, index) => (
            <details key={index} className="pd-question">
              <summary>
                <span>
                  <ProductDescriptionInline markdown={question} />
                </span>
              </summary>
              <ProductDescriptionMarkdown
                markdown={answer}
                imageAltFallback={imageAltFallback}
                part
              />
            </details>
          ))}
        </details>
      )
    case "plain":
      return (
        <ProductDescriptionMarkdown
          markdown={block.markdown}
          imageAltFallback={imageAltFallback}
          part
        />
      )
  }
}

function Content({
  content,
  imageAltFallback,
}: {
  content: DescriptionContent[]
  imageAltFallback?: string
}) {
  return (
    <>
      {content.map((piece, index) => (
        <Piece key={index} piece={piece} imageAltFallback={imageAltFallback} />
      ))}
    </>
  )
}

function Piece({
  piece,
  imageAltFallback,
}: {
  piece: DescriptionContent
  imageAltFallback?: string
}): ReactElement {
  switch (piece.kind) {
    case "text":
      return (
        <ProductDescriptionMarkdown
          markdown={piece.markdown}
          imageAltFallback={imageAltFallback}
          part
        />
      )
    case "evidence":
      return (
        <p className="pd-evidence">
          <ProductDescriptionInline markdown={piece.markdown} />
        </p>
      )
    case "photos":
      return (
        <Photos images={piece.images} imageAltFallback={imageAltFallback} />
      )
  }
}

function Heading({ value }: { value: string }) {
  return (
    <h2 className="pd-heading">
      <ProductDescriptionInline markdown={value} />
    </h2>
  )
}

function Title({
  title,
  emphasis,
}: {
  title: string
  emphasis: string | null
}) {
  return (
    <>
      <ProductDescriptionInline markdown={title} />
      {emphasis === null ? null : (
        <>
          {" "}
          <strong>
            <ProductDescriptionInline markdown={emphasis} />
          </strong>
        </>
      )}
    </>
  )
}

function Photos({
  images,
  imageAltFallback,
  loading,
}: {
  images: ProductImageReference[]
  imageAltFallback?: string
  loading?: "lazy" | "eager"
}) {
  const gallery = images.length >= GALLERY_PHOTOS

  return (
    <div className={gallery ? "pd-photos pd-gallery" : "pd-photos"}>
      {images.map((image, index) => (
        <figure key={index} className="pd-photo">
          <DescriptionImage
            src={
              /^(https?:)?\/\//i.test(image.fileId)
                ? image.fileId
                : getThumbnailUrl(image.fileId)
            }
            alt={image.alt || imageAltFallback || ""}
            loading={loading}
          />
          {gallery && image.alt ? (
            <figcaption aria-hidden="true">{image.alt}</figcaption>
          ) : null}
        </figure>
      ))}
    </div>
  )
}
