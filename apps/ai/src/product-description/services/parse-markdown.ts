import type { DescriptionNode } from '@packages/product-description';

/** remark 는 ESM 만 있어서 부를 때 불러온다. 어드민 화면의 parseProductDescription 과 확장 구성이 같아야 한다. */
export async function loadMarkdownParser(): Promise<(markdown: string) => DescriptionNode> {
  const [{ unified }, { default: remarkParse }, { default: remarkGfm }, { default: remarkDirective }] =
    await Promise.all([import('unified'), import('remark-parse'), import('remark-gfm'), import('remark-directive')]);
  const processor = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);

  return (markdown) => processor.parse(markdown);
}
