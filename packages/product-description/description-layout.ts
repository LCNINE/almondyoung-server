import { parseProductImageDirective, PRODUCT_IMAGE_DIRECTIVE_NAME, type ProductImageReference } from './directive';
import { parseHashtagParagraph } from './hashtag-paragraph';

export type DescriptionNode = {
  type: string;
  name?: string;
  value?: string;
  depth?: number;
  ordered?: boolean | null;
  start?: number | null;
  checked?: boolean | null;
  attributes?: Record<string, unknown> | null;
  children?: DescriptionNode[];
  position?: { start: { offset?: number }; end: { offset?: number } };
};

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
  | {
      kind: 'feature';
      title: string;
      emphasis: string | null;
      body: string[];
      evidence: string | null;
      images: ProductImageReference[];
    }
  | { kind: 'steps'; heading: string; steps: string[]; images: ProductImageReference[] }
  | { kind: 'gallery'; images: ProductImageReference[] }
  | { kind: 'folded'; heading: string; markdown: string; questions: DescriptionQuestion[] }
  | { kind: 'plain'; markdown: string };

type FeatureBlock = Extract<DescriptionBlock, { kind: 'feature' }>;
type Section = { heading: DescriptionNode | null; nodes: DescriptionNode[] };

const CAUTION_HEADING = '사용 시 주의사항';
const MAX_POINTS = 5;
const MIN_GALLERY_PHOTOS = 3;
const REFERENCE_TYPES = ['definition', 'footnoteDefinition'];
const LIST_MARKER = /^([-+*]|\d+[.)])(\s|$)/;

export function toDescriptionBlocks(
  markdown: string,
  parse: (markdown: string) => DescriptionNode,
): DescriptionBlock[] {
  const nodes = parse(markdown).children ?? [];
  const title = nodes[0];

  if (
    !isHeading(title, 1) ||
    !title.children?.length ||
    markdown.startsWith('\uFEFF') ||
    nodes.some((node) => contains(node, ({ type }) => REFERENCE_TYPES.includes(type)))
  ) {
    return [{ kind: 'plain', markdown }];
  }

  return new DescriptionLayout(markdown).build(title, nodes.slice(1));
}

export function toInlineMarkdown(text: string): string {
  return text.includes('\n') ? text : `# ${text} #`;
}

class DescriptionLayout {
  constructor(private readonly source: string) {}

  build(title: DescriptionNode, rest: DescriptionNode[]): DescriptionBlock[] {
    const quote = this.hookOf(rest[0]);
    const afterQuote = quote === null ? rest : rest.slice(1);
    const image = photoOf(afterQuote[0]);
    const content = image ? afterQuote.slice(1) : afterQuote;

    const last = content.length > 0 ? content[content.length - 1] : undefined;
    const hashtags = last && isHashtags(last) ? last : null;
    const sections = toSections(hashtags ? content.slice(0, -1) : content);
    const blocks = sections.flatMap((section) => this.sectionBlocks(section));

    return [
      { kind: 'hero', ...this.splitTitle(title), hook: quote, image },
      ...blocks.filter((block) => block.kind !== 'folded'),
      ...blocks.filter((block) => block.kind === 'folded'),
      ...(hashtags ? this.plain([hashtags]) : []),
    ];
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

    if (textOf(heading).trim() === CAUTION_HEADING) {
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

  private feature(heading: DescriptionNode, nodes: DescriptionNode[]): FeatureBlock | null {
    const texts = nodes.filter((node) => !photoOf(node));
    const switches = nodes.filter((node, index) => index > 0 && !photoOf(node) !== !photoOf(nodes[index - 1]));

    if (!heading.children?.length || switches.length > 1 || !texts.every(isPlainText)) {
      return null;
    }

    const last = texts.length > 0 ? texts[texts.length - 1] : undefined;
    const evidence =
      last && last.children?.length === 1 && last.children[0].type === 'emphasis' ? last.children[0] : null;

    return {
      kind: 'feature',
      ...this.splitTitle(heading),
      body: (evidence ? texts.slice(0, -1) : texts).map((node) => this.blocks([node])),
      evidence: evidence ? this.inner(evidence) : null,
      images: photosOf(nodes),
    };
  }

  private steps(heading: string, nodes: DescriptionNode[]): DescriptionBlock | null {
    const images = photosOf(nodes);
    const others = nodes.filter((node) => !photoOf(node));
    const list = others[0];

    if (images.length === 0 || others.length !== 1 || !isFlatList(list) || !list.ordered || (list.start ?? 1) !== 1) {
      return null;
    }

    if (list.children?.some(isTask)) {
      return null;
    }

    return {
      kind: 'steps',
      heading,
      steps: (list.children ?? []).map((item) => this.inner(item)),
      images,
    };
  }

  private points(heading: string, nodes: DescriptionNode[]): DescriptionBlock | null {
    const list = nodes[0];
    const items = list.children ?? [];

    if (nodes.length !== 1 || !isFlatList(list) || list.ordered || items.length > MAX_POINTS || items.some(isTask)) {
      return null;
    }

    return { kind: 'points', heading, items: items.map((item) => this.point(item)) };
  }

  private point(item: DescriptionNode): { title: string; text: string } {
    const whole = this.inner(item);
    const strong = item.children?.[0].children?.[0];

    if (whole.includes('\n') || strong?.type !== 'strong') {
      return { title: whole, text: '' };
    }

    const rest = this.source.slice(endOf(strong), endOf(item.children?.[0]));

    if (/^\s*[:：]/.test(rest)) {
      const colon = rest.search(/[:：]/) + 1;

      return { title: this.source.slice(startOf(strong), endOf(strong) + colon), text: rest.slice(colon).trim() };
    }

    if (rest !== '' && !/^\s/.test(rest)) {
      return { title: whole, text: '' };
    }

    return { title: this.inner(strong), text: rest.trim() };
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

    if (node.type !== 'paragraph' || strong?.type !== 'strong' || !textOf(strong).startsWith('Q.')) {
      return false;
    }

    const rest = this.source.slice(endOf(strong), endOf(node));

    return (
      !this.inner(strong).includes('\n') &&
      /^(\\|[ \t]*)(\r?\n|$)/.test(rest) &&
      !LIST_MARKER.test(this.afterBreak(node).trimStart())
    );
  }

  private question(node: DescriptionNode, following: DescriptionNode[]): DescriptionQuestion {
    const strong = node.children?.[0];
    const own = this.afterBreak(node).trimStart();
    const start = own === '' ? blockStart(this.source, following[0]) : endOf(node) - own.length;
    const end = endOf(following.length > 0 ? following[following.length - 1] : node);

    return {
      question: strong ? this.inner(strong) : '',
      answer: own === '' && following.length === 0 ? '' : this.source.slice(start, end),
    };
  }

  private afterBreak(node: DescriptionNode): string {
    return this.source.slice(endOf(node.children?.[0]), endOf(node)).replace(/^\\(?=\r?\n)/, '');
  }

  private hookOf(node: DescriptionNode | undefined): string | null {
    const paragraph = node?.children?.[0];

    if (node?.type !== 'blockquote' || node.children?.length !== 1 || !paragraph || !isPlainText(paragraph)) {
      return null;
    }

    const hook = this.inner(node);

    return paragraph.type === 'paragraph' && !hook.includes('\n') ? hook : null;
  }

  private splitTitle(heading: DescriptionNode): { title: string; emphasis: string | null } {
    const children = heading.children ?? [];
    const last = children[children.length - 1];
    const whole = this.inner(heading);
    const before = this.source.slice(startOf(children[0]), startOf(last));

    if (last?.type !== 'strong' || whole.includes('\n') || !/\S\s+$/.test(before)) {
      return { title: whole, emphasis: null };
    }

    return { title: before.trimEnd(), emphasis: this.inner(last) };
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
    const children = node.children ?? [];

    return children.length === 0 ? '' : this.source.slice(startOf(children[0]), endOf(children[children.length - 1]));
  }

  private blocks(nodes: DescriptionNode[]): string {
    return nodes.length === 0
      ? ''
      : this.source.slice(blockStart(this.source, nodes[0]), endOf(nodes[nodes.length - 1]));
  }
}

function startOf(node: DescriptionNode | undefined): number {
  return node?.position?.start.offset ?? 0;
}

function endOf(node: DescriptionNode | undefined): number {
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

function isHashtags(node: DescriptionNode): boolean {
  return (
    node.type === 'paragraph' &&
    (node.children ?? []).every((child) => child.type === 'text') &&
    parseHashtagParagraph(textOf(node)) !== null
  );
}

function hasPhoto(node: DescriptionNode): boolean {
  return contains(node, ({ type, name }) => type === 'image' || name === PRODUCT_IMAGE_DIRECTIVE_NAME);
}

function photoOf(node: DescriptionNode | undefined): ProductImageReference | null {
  if (node?.type !== 'leafDirective' || node.children?.length) {
    return null;
  }

  const parsed = parseProductImageDirective(node);

  return parsed.ok ? { fileId: parsed.fileId, alt: parsed.alt } : null;
}

function photosOf(nodes: DescriptionNode[]): ProductImageReference[] {
  return nodes.flatMap((node) => photoOf(node) ?? []);
}

function contains(node: DescriptionNode, matches: (node: DescriptionNode) => boolean): boolean {
  return matches(node) || (node.children ?? []).some((child) => contains(child, matches));
}

function textOf(node: DescriptionNode): string {
  return node.value ?? (node.children ?? []).map(textOf).join('');
}
