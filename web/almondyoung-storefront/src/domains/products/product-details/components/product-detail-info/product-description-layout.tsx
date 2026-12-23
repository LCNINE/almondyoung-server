"use client"

import { useMemo } from "react"
import {
  type DescriptionBlock,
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
}: {
  markdown: string
  imageAltFallback?: string
}) {
  const blocks = useMemo(
    () => toDescriptionBlocks(markdown, parseProductDescription),
    [markdown]
  )

  if (blocks[0].kind === "plain") {
    return (
      <ProductDescriptionMarkdown
        markdown={markdown}
        imageAltFallback={imageAltFallback}
      />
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
}) {
  switch (block.kind) {
    case "hero":
      return (
        <header className="pd-hero">
          {block.image ? (
            <Photos
              images={[block.image]}
              imageAltFallback={imageAltFallback}
              loading="eager"
            />
          ) : null}
          <h1>
            <Title title={block.title} emphasis={block.emphasis} />
          </h1>
          {block.hook === null ? null : (
            <blockquote>
              <ProductDescriptionInline markdown={block.hook} />
            </blockquote>
          )}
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
          {block.body.map((markdown, index) => (
            <ProductDescriptionMarkdown
              key={index}
              markdown={markdown}
              imageAltFallback={imageAltFallback}
              part
            />
          ))}
          {block.evidence === null ? null : (
            <p className="pd-evidence">
              <ProductDescriptionInline markdown={block.evidence} />
            </p>
          )}
          <Photos images={block.images} imageAltFallback={imageAltFallback} />
        </section>
      )
    case "steps":
      return (
        <section>
          <Heading value={block.heading} />
          <ol role="list" className="pd-steps">
            {block.steps.map((step, index) => (
              <li key={index}>
                <ProductDescriptionInline markdown={step} />
              </li>
            ))}
          </ol>
          <Photos images={block.images} imageAltFallback={imageAltFallback} />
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
          <strong className="pd-emphasis">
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
  if (images.length === 0) {
    return null
  }

  const gallery = images.length >= GALLERY_PHOTOS

  return (
    <div className={gallery ? "pd-photos pd-gallery" : "pd-photos"}>
      {images.map((image, index) => (
        <figure key={index} className="pd-photo">
          <DescriptionImage
            src={getThumbnailUrl(image.fileId)}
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
