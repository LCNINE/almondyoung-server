import { ProductDescriptionMarkdown } from "../product-detail-info/product-description-markdown"

export function TemplateAddendumSection({
  markdown,
  name,
}: {
  markdown: string
  name: string
}) {
  return (
    <section>
      <ProductDescriptionMarkdown markdown={markdown} imageAltFallback={name} />
    </section>
  )
}
