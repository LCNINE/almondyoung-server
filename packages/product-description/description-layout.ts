import {
  isImageOfFile,
  parseProductImageDirective,
  PRODUCT_IMAGE_DIRECTIVE_NAME,
  readProductImage,
  type ProductImageReference,
} from './directive';
import { parseHashtagParagraph } from './hashtag-paragraph';

export type DescriptionNode = {
  type: string;
  name?: string;
  value?: string;
  url?: string;
  alt?: string | null;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  spread?: boolean | null;
  attributes?: Record<string, unknown> | null;
  children?: DescriptionNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

export type DescriptionContent =
  | { kind: 'text'; markdown: string }
  | { kind: 'evidence'; markdown: string }
  | { kind: 'photos'; images: ProductImageReference[] };

export type DescriptionQuestion = { question: string; answer: string };

export type DescriptionBlock =
  | {
      kind: 'hero';
      title: string;
      emphasis: string | null;
      hook: string | null;
      image: ProductImageReference | null;
    }
  | { kind: 'section'; heading: string; markdown: string }
  | { kind: 'points'; heading: string; items: { title: string; text: string }[] }
  | { kind: 'feature'; title: string; emphasis: string | null; content: DescriptionContent[] }
  | { kind: 'steps'; heading: string; content: DescriptionContent[] }
  | { kind: 'gallery'; images: ProductImageReference[] }
  | { kind: 'folded'; heading: string; markdown: string; questions: DescriptionQuestion[] }
  | { kind: 'plain'; markdown: string };

export type Parse = (markdown: string) => DescriptionNode;
type Section = { heading: DescriptionNode | null; nodes: DescriptionNode[] };

export const SECTION_TITLES = { caution: '사용 시 주의사항', questions: '자주 묻는 질문' } as const;

const MAX_POINTS = 5;
const MIN_GALLERY_PHOTOS = 3;
const REFERENCE_TYPES = ['definition', 'footnoteDefinition'];

export function toDescriptionBlocks(
  markdown: string,
  parse: Parse,
  primary: ProductImageReference | null = null,
): DescriptionBlock[] {
  try {
    const source = markdown.replace(/\r\n?/g, '\n');
    const blocks = split(source, parse) ?? [{ kind: 'plain', markdown }];

    return primary ? placePrimary(blocks, source, parse, primary) : blocks;
  } catch {
    return [{ kind: 'plain', markdown }];
  }
}

function placePrimary(
  blocks: DescriptionBlock[],
  source: string,
  parse: Parse,
  primary: ProductImageReference,
): DescriptionBlock[] {
  const nodes = (parse(source).children ?? []).filter(({ type }) => !REFERENCE_TYPES.includes(type));
  const isIntroduction = (node: DescriptionNode) => node.type === 'blockquote' && !hasPhoto(node);
  const first = nodes.findIndex((node) => !isIntroduction(node) && !isHeading(node, 1));
  let photo: DescriptionNode | undefined = nodes[first];

  while (photo?.children?.length && !readProductImage(photo)) {
    photo = photo.children[0];
  }

  if (!photo || !isImageOfFile(photo, primary.fileId)) {
    return withPrimary(blocks, primary);
  }

  const [top] = blocks;
  const before = nodes.slice(top.kind === 'hero' ? 1 : 0, first);
  const isWhole = nodes[first] === photo || nodes[first].children?.includes(photo);

  if ((top.kind === 'hero' && top.image) || before.length === 0 || !before.every(isIntroduction) || !isWhole) {
    return blocks;
  }

  const rest = source.slice(0, startOf(photo)) + source.slice(endOf(photo));
  const lettersOf = (text: string) => textOf(parse(text)).replace(/\s+/g, '');

  if (lettersOf(rest) !== lettersOf(source)) {
    return blocks;
  }

  return withPrimary(split(rest, parse) ?? [{ kind: 'plain', markdown: rest }], {
    ...primary,
    alt: readProductImage(photo)?.alt ?? '',
  });
}

function withPrimary(blocks: DescriptionBlock[], primary: ProductImageReference): DescriptionBlock[] {
  const [first, ...rest] = blocks;

  if (first.kind !== 'hero') {
    return [{ kind: 'gallery', images: [primary] }, ...blocks];
  }

  const own: DescriptionBlock[] = first.image ? [{ kind: 'gallery', images: [first.image] }] : [];

  return [{ ...first, image: primary }, ...own, ...rest];
}

function split(source: string, parse: Parse): DescriptionBlock[] | null {
  const nodes = parse(source).children ?? [];
  const title = nodes[0];

  if (
    !isHeading(title, 1) ||
    !title.children?.length ||
    !/^#([ \t\n]|$)/.test(source.slice(startOf(title), endOf(title))) ||
    source.startsWith('\uFEFF') ||
    hasBrokenPhoto(title) ||
    nodes.some((node) => contains(node, ({ type }) => REFERENCE_TYPES.includes(type)))
  ) {
    return null;
  }

  return new DescriptionLayout(source, parse).build(title, nodes.slice(1));
}

export function toInlineMarkdown(text: string): string {
  return text.includes('\n') ? text : `# ${text} #`;
}

class PieceMismatch extends Error {}

class DescriptionLayout {
  constructor(
    private readonly source: string,
    private readonly parse: Parse,
  ) {}

  build(title: DescriptionNode, rest: DescriptionNode[]): DescriptionBlock[] {
    const quote = this.hookOf(rest[0]);
    const afterQuote = quote === null ? rest : rest.slice(1);
    const image = photoOf(afterQuote[0]);
    const content = image ? afterQuote.slice(1) : afterQuote;

    const sections = toSections(content);
    const final = sections[sections.length - 1];
    const last = final.nodes[final.nodes.length - 1];
    const hashtags = last && isHashtags(last) && !wholeOf(final).some(hasBrokenPhoto) ? last : null;

    if (hashtags) {
      final.nodes.pop();
    }

    const blocks = sections.flatMap((section) => this.sectionOrWhole(section));

    return [
      { kind: 'hero', ...this.splitTitle(title), hook: quote, image },
      ...blocks.filter((block) => block.kind !== 'folded'),
      ...blocks.filter((block) => block.kind === 'folded'),
      ...(hashtags ? this.plain([hashtags]) : []),
    ];
  }

  private sectionOrWhole(section: Section): DescriptionBlock[] {
    const whole = wholeOf(section);

    try {
      if (whole.some(hasBrokenPhoto)) {
        throw new PieceMismatch();
      }

      return this.sectionBlocks(section);
    } catch (error) {
      if (!(error instanceof PieceMismatch)) {
        throw error;
      }

      return [{ kind: 'plain', markdown: this.blocks(whole) }];
    }
  }

  private sectionBlocks({ heading, nodes }: Section): DescriptionBlock[] {
    if (!heading) {
      return this.features(nodes);
    }

    const inPlace = [heading, ...nodes];

    if (!isHeading(heading, 2) || !heading.children?.length || nodes.length === 0 || nodes.some(isHashtags)) {
      return this.plain(inPlace);
    }

    const title = this.inner(heading);

    if (textOf(heading).trim() === SECTION_TITLES.caution) {
      return [this.fold(title, nodes)];
    }

    const firstFeature = nodes.findIndex((node) => isHeading(node, 3));

    if (firstFeature !== -1) {
      return [...this.lead(heading, nodes.slice(0, firstFeature)), ...this.features(nodes.slice(firstFeature))];
    }

    const steps = this.steps(title, nodes);

    if (steps) {
      return [steps];
    }

    const points = this.points(title, nodes);

    if (points) {
      return [points];
    }

    return nodes.some(hasPhoto) ? this.plain(inPlace) : [this.fold(title, nodes)];
  }

  private lead(heading: DescriptionNode, nodes: DescriptionNode[]): DescriptionBlock[] {
    if (nodes.some(hasPhoto)) {
      return this.plain([heading, ...nodes]);
    }

    return [{ kind: 'section', heading: this.inner(heading), markdown: this.blocks(nodes) }];
  }

  private features(nodes: DescriptionNode[]): DescriptionBlock[] {
    const starts = nodes.flatMap((node, index) => (isHeading(node, 3) ? [index] : []));
    const before = nodes.slice(0, starts[0] ?? nodes.length);

    return [
      ...this.plain(before),
      ...starts.flatMap((start, index) => {
        const own = nodes.slice(start, starts[index + 1] ?? nodes.length);

        return this.feature(own[0], own.slice(1)) ?? this.plain(own);
      }),
    ];
  }

  private feature(heading: DescriptionNode, nodes: DescriptionNode[]): DescriptionBlock | null {
    const content = this.content(nodes);

    return heading.children?.length && content ? { kind: 'feature', ...this.splitTitle(heading), content } : null;
  }

  private steps(heading: string, nodes: DescriptionNode[]): DescriptionBlock | null {
    const numbered = nodes.some((node) => node.type === 'list' && node.ordered && !node.children?.some(isTask));
    const content = numbered && nodes.some(hasPhoto) ? this.content(nodes) : null;

    return content ? { kind: 'steps', heading, content } : null;
  }

  private content(nodes: DescriptionNode[]): DescriptionContent[] | null {
    if (!nodes.every((node) => photoOf(node) || isPlainText(node))) {
      return null;
    }

    const content: DescriptionContent[] = [];

    for (const node of nodes) {
      const image = photoOf(node);
      const last = content[content.length - 1];

      if (image && last?.kind === 'photos') {
        last.images.push(image);
      } else if (image) {
        content.push({ kind: 'photos', images: [image] });
      } else {
        content.push(
          isEvidence(node)
            ? { kind: 'evidence', markdown: this.inner(node) }
            : { kind: 'text', markdown: this.blocks([node]) },
        );
      }
    }

    return content;
  }

  private points(heading: string, nodes: DescriptionNode[]): DescriptionBlock | null {
    const list = nodes[0];
    const items = list.children ?? [];

    if (
      nodes.length !== 1 ||
      !isFlatList(list) ||
      list.ordered ||
      items.length > MAX_POINTS ||
      items.some(isTask) ||
      countHashtags([list]) > 0
    ) {
      return null;
    }

    return { kind: 'points', heading, items: items.map((item) => this.point(item)) };
  }

  private point(item: DescriptionNode): { title: string; text: string } {
    const whole = { title: this.inner(item), text: '' };
    const paragraph = item.children?.[0];
    const strong = paragraph?.children?.[0];

    if (whole.title.includes('\n') || strong?.type !== 'strong') {
      return whole;
    }

    const rest = this.source.slice(endOf(strong), endOf(paragraph));
    const [separator] = /^([ \t\n]*[:：])?([ \t\n]+|$)/.exec(rest) ?? [];

    if (separator === undefined) {
      return whole;
    }

    const title = this.source.slice(startOf(strong), endOf(strong)) + trimEnd(separator);
    const text = trimEnd(rest.slice(separator.length));

    this.verify([toInlineMarkdown(title), toInlineMarkdown(text)], paragraph?.children ?? [], true);

    return { title, text };
  }

  private fold(heading: string, nodes: DescriptionNode[]): DescriptionBlock {
    const starts = nodes.flatMap((node, index) => (this.isQuestion(node) ? [index] : []));

    return {
      kind: 'folded',
      heading,
      markdown: this.blocks(nodes.slice(0, starts[0] ?? nodes.length)),
      questions: starts.map((start, index) =>
        this.question(nodes[start], nodes.slice(start + 1, starts[index + 1] ?? nodes.length)),
      ),
    };
  }

  private isQuestion(node: DescriptionNode): boolean {
    const strong = node.children?.[0];

    return (
      node.type === 'paragraph' &&
      strong?.type === 'strong' &&
      textOf(strong).startsWith('Q.') &&
      /^(\\|[ \t]*)(\r?\n|$)/.test(this.source.slice(endOf(strong), endOf(node)))
    );
  }

  private question(node: DescriptionNode, following: DescriptionNode[]): DescriptionQuestion {
    const [strong, ...afterStrong] = node.children ?? [];
    const rest = afterStrong[0]?.type === 'break' ? afterStrong.slice(1) : afterStrong;
    const question = this.source.slice(startOf(strong), endOf(strong));

    this.verify([toInlineMarkdown(question)], [strong], true);

    if (rest.length === 0) {
      return { question, answer: this.blocks(following) };
    }

    const own = this.source.slice(startOf(rest[0]), endOf(node)).replace(/^[ \t\n]+/, '');
    const end = endOf(following[following.length - 1] ?? node);
    const answer = this.source.slice(endOf(node) - own.length, end);

    this.verify([answer], [{ type: 'paragraph', children: rest }, ...following], false, [node, ...following]);

    return { question, answer };
  }

  private hookOf(node: DescriptionNode | undefined): string | null {
    if (
      node?.type !== 'blockquote' ||
      node.children?.length !== 1 ||
      this.source.slice(startOf(node), endOf(node)).includes('\n')
    ) {
      return null;
    }

    const [paragraph] = node.children;

    if (paragraph.type !== 'paragraph' || hasPhoto(paragraph) || isHashtags(paragraph)) {
      return null;
    }

    return this.inner(node);
  }

  private splitTitle(heading: DescriptionNode): { title: string; emphasis: string | null } {
    const children = heading.children ?? [];
    const last = children[children.length - 1];
    const whole = this.inner(heading);
    const before = this.source.slice(startOf(children[0]), startOf(last));

    const title = trimEnd(before);

    if (last?.type !== 'strong' || whole.includes('\n') || title === '' || title === before) {
      return { title: whole, emphasis: null };
    }

    this.verify([toInlineMarkdown(title)], children.slice(0, -1), true);

    return { title, emphasis: this.inner(last) };
  }

  private plain(nodes: DescriptionNode[]): DescriptionBlock[] {
    const blocks: DescriptionBlock[] = [];
    let index = 0;
    let pending: DescriptionNode[] = [];

    const flush = () => {
      if (pending.length > 0) {
        blocks.push({ kind: 'plain', markdown: this.blocks(pending) });
      }

      pending = [];
    };

    while (index < nodes.length) {
      const next = nodes.findIndex((node, at) => at >= index && !photoOf(node));
      const run = nodes.slice(index, next === -1 ? nodes.length : next);

      if (run.length >= MIN_GALLERY_PHOTOS) {
        flush();
        blocks.push({ kind: 'gallery', images: photosOf(run) });
      } else {
        pending.push(...run);
      }

      index += run.length;

      if (index < nodes.length) {
        pending.push(nodes[index]);
        index += 1;
      }
    }

    flush();

    return blocks;
  }

  private inner(node: DescriptionNode): string {
    const children =
      node.type === 'listItem' || node.type === 'blockquote' ? node.children?.[0].children : node.children;

    if (!children?.length) {
      return '';
    }

    const inner = this.source.slice(startOf(children[0]), endOf(children[children.length - 1]));

    this.verify([toInlineMarkdown(inner)], children, true);

    return inner;
  }

  private blocks(nodes: DescriptionNode[]): string {
    if (nodes.length === 0) {
      return '';
    }

    const markdown = this.source.slice(blockStart(this.source, nodes[0]), endOf(nodes[nodes.length - 1]));

    this.verify([markdown], nodes);

    return markdown;
  }

  private verify(pieces: string[], expected: DescriptionNode[], inline = false, original = expected) {
    const parsed = pieces.flatMap((piece) => {
      const nodes = this.parse(piece).children ?? [];

      if (!inline) {
        return nodes;
      }

      if (nodes.length !== 1 || !['heading', 'paragraph'].includes(nodes[0].type)) {
        throw new PieceMismatch();
      }

      return nodes[0].children ?? [];
    });

    if (signatureOf(parsed) !== signatureOf(expected) || countHashtags(parsed) !== countHashtags(original)) {
      throw new PieceMismatch();
    }
  }
}

type ComparableNode = Omit<DescriptionNode, 'children'> & { children?: ComparableNode[] };

function signatureOf(nodes: DescriptionNode[]): string {
  return JSON.stringify(toComparable(nodes));
}

function toComparable(nodes: DescriptionNode[]): ComparableNode[] {
  const merged: ComparableNode[] = [];

  for (const node of nodes) {
    const last = merged[merged.length - 1];

    if (node.type !== 'text') {
      merged.push({ ...node, position: undefined, children: node.children && toComparable(node.children) });
      continue;
    }

    const value = (node.value ?? '').replace(/[ \t\n]+/g, '');

    if (last?.type === 'text') {
      last.value = `${last.value}${value}`;
    } else if (value !== '') {
      merged.push({ type: 'text', value });
    }
  }

  return merged;
}

function trimEnd(text: string): string {
  let end = text.length;

  while (end > 0 && ' \t\n'.includes(text[end - 1])) {
    end -= 1;
  }

  return text.slice(0, end);
}

export function startOf(node: DescriptionNode | undefined): number {
  return node?.position?.start.offset ?? 0;
}

export function endOf(node: DescriptionNode | undefined): number {
  return node?.position?.end.offset ?? 0;
}

function blockStart(source: string, node: DescriptionNode | undefined): number {
  let start = startOf(node);

  while (start > 0 && (source[start - 1] === ' ' || source[start - 1] === '\t')) {
    start -= 1;
  }

  return start;
}

function toSections(nodes: DescriptionNode[]): Section[] {
  const sections: Section[] = [{ heading: null, nodes: [] }];

  for (const node of nodes) {
    if (isHeading(node, 1) || isHeading(node, 2)) {
      sections.push({ heading: node, nodes: [] });
    } else {
      sections[sections.length - 1].nodes.push(node);
    }
  }

  return sections;
}

function isHeading(node: DescriptionNode | undefined, depth: number): node is DescriptionNode {
  return node?.type === 'heading' && node.depth === depth;
}

function isTask(item: DescriptionNode): boolean {
  return typeof item.checked === 'boolean';
}

function isFlatList(node: DescriptionNode): boolean {
  return (
    node.type === 'list' &&
    !hasPhoto(node) &&
    (node.children ?? []).every((item) => item.children?.length === 1 && item.children[0].type === 'paragraph')
  );
}

function isPlainText(node: DescriptionNode): boolean {
  return (node.type === 'paragraph' && !hasPhoto(node)) || isFlatList(node);
}

function isEvidence(node: DescriptionNode): boolean {
  return node.type === 'paragraph' && node.children?.length === 1 && node.children[0].type === 'emphasis';
}

function isHashtags(node: DescriptionNode): boolean {
  const children = node.children ?? [];

  return (
    node.type === 'paragraph' &&
    children.every(({ type }) => type === 'text' || type === 'html') &&
    parseHashtagParagraph(children.map(textOf).join('')) !== null
  );
}

function hasBrokenPhoto(node: DescriptionNode): boolean {
  return contains(
    node,
    (inner) => inner.name === PRODUCT_IMAGE_DIRECTIVE_NAME && !parseProductImageDirective(inner).ok,
  );
}

function wholeOf({ heading, nodes }: Section): DescriptionNode[] {
  return heading ? [heading, ...nodes] : nodes;
}

function countHashtags(nodes: DescriptionNode[]): number {
  return nodes.reduce((count, node) => count + (isHashtags(node) ? 1 : countHashtags(drawnChildren(node))), 0);
}

function drawnChildren(node: DescriptionNode): DescriptionNode[] {
  const children = node.children ?? [];

  if (node.type !== 'list' || isLooseList(node)) {
    return children;
  }

  return children.flatMap((item) => (item.children ?? []).filter(({ type }) => type !== 'paragraph'));
}

function isLooseList(list: DescriptionNode): boolean {
  return Boolean(list.spread) || (list.children ?? []).some((item) => item.spread ?? (item.children ?? []).length > 1);
}

function hasPhoto(node: DescriptionNode): boolean {
  return contains(node, ({ type, name }) => type === 'image' || name === PRODUCT_IMAGE_DIRECTIVE_NAME);
}

function photoOf(node: DescriptionNode | undefined): ProductImageReference | null {
  return node?.type === 'leafDirective' && !node.children?.length ? readProductImage(node) : null;
}

function photosOf(nodes: DescriptionNode[]): ProductImageReference[] {
  return nodes.flatMap((node) => photoOf(node) ?? []);
}

function contains(node: DescriptionNode, matches: (node: DescriptionNode) => boolean): boolean {
  return matches(node) || (node.children ?? []).some((child) => contains(child, matches));
}

export function textOf(node: DescriptionNode): string {
  return node.value ?? (node.children ?? []).map(textOf).join('');
}
