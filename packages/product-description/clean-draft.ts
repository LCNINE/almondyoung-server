import { endOf, startOf, textOf, type DescriptionNode, type Parse } from './description-layout';
import { PRODUCT_IMAGE_DIRECTIVE_NAME } from './directive';
import { parseHashtagParagraph } from './hashtag-paragraph';

const MARKS = /\[\[src-\d+(?:,[ \t]*src-\d+)*\]\]|(?<!\[)\[src-\d+\]/g;
const LINK_TYPES = ['link', 'linkReference'];
const LEAF_TYPES = ['paragraph', 'heading', 'tableCell'];
const INLINE_TYPES = ['textDirective', 'strong', 'emphasis', 'delete'];
const UNSEEN = { position: undefined, spread: undefined };
const EMPTIED_TYPES = ['paragraph', 'tableRow', 'strong', 'emphasis', 'delete'];

export type Citation = { ids: string[]; at: number };

type Found = { node: DescriptionNode; leaf: DescriptionNode; isLinked: boolean };
type Shape = string | { type: string; children: Shape[] };

const childrenOf = (node: DescriptionNode) => node.children ?? [];
const withDescendants = (node: DescriptionNode): DescriptionNode[] => [
  node,
  ...childrenOf(node).flatMap(withDescendants),
];
const isPhoto = ({ name }: DescriptionNode) => name === PRODUCT_IMAGE_DIRECTIVE_NAME;

export function dropMarks(text: string): string {
  return text.replace(MARKS, '');
}

export function dropComments(source: string, parse: Parse): string {
  let written = '';
  let from = 0;

  for (const node of withDescendants(parse(source))) {
    if (node.type === 'html') {
      written += source.slice(from, startOf(node));
      written += source.slice(startOf(node), endOf(node)).replace(/<!--[\s\S]*?-->/g, '');
      from = endOf(node);
    }
  }

  return written + source.slice(from);
}

export function cleanDraft(
  written: string,
  parse: Parse,
): { markdown: string; citations: Citation[]; keywords: string[] } {
  const draft = new Draft(written, parse);

  draft.dropPhotos();
  draft.dropMarks();

  const keywords = draft.takeHashtags();
  const start = /^(?:[ \t]*\n)*/.exec(draft.text)?.[0].length ?? 0;

  return {
    markdown: draft.text.slice(start).trimEnd(),
    citations: draft.citations.filter(({ at }) => at >= start).map(({ ids, at }) => ({ ids, at: at - start })),
    keywords,
  };
}

const withoutPhotos = (node: DescriptionNode): DescriptionNode[] => {
  if (!isPhoto(node)) {
    return [node];
  }

  return node.type === 'containerDirective' ? childrenOf(node).flatMap(withoutPhotos) : [];
};

const isEmptyCell = (shape: Shape) =>
  typeof shape === 'object' && shape.type === 'tableCell' && shape.children.length === 0;

/** 강조 안의 처음과 끝은 줄의 처음과 끝이 아니어서, 거기 있는 줄바꿈도 앞뒤 글을 나눈다. */
function shapesOf(nodes: DescriptionNode[], isInLine = false): Shape[] {
  const shapes: Shape[] = [];
  let text = '';
  const isAtLineStart = () => {
    const last = shapes[shapes.length - 1];

    return (last === undefined && !isInLine) || (typeof last === 'object' && last.type === 'break');
  };
  const flush = (isAtLineEnd: boolean) => {
    const lines = dropMarks(text)
      .replace(/[^\S\n]+/g, '')
      .replace(/\n+/g, '\n')
      .replace(isAtLineStart() ? /^\n/ : '', '')
      .replace(isAtLineEnd ? /\n$/ : '', '');

    if (lines) {
      shapes.push(lines);
    }

    text = '';
  };

  for (const node of nodes.flatMap(withoutPhotos)) {
    const children = shapesOf(childrenOf(node), [...INLINE_TYPES, ...LINK_TYPES].includes(node.type));

    if (node.type === 'text') {
      text += node.value ?? '';
    } else if (!EMPTIED_TYPES.includes(node.type) || !children.every(isEmptyCell)) {
      flush(node.type === 'break');

      if (node.type !== 'break' || !isAtLineStart()) {
        shapes.push({ ...node, ...UNSEEN, children });
      }
    }
  }

  flush(!isInLine);

  if (shapes.length > 0 && !isInLine && isAtLineStart()) {
    shapes.pop();
  }

  return shapes;
}

class Draft {
  citations: Citation[] = [];

  constructor(
    public text: string,
    private readonly parse: Parse,
  ) {}

  dropPhotos() {
    const isOnlyPhoto = (node: DescriptionNode) =>
      node.type !== 'tableRow' &&
      withDescendants(node).some(isPhoto) &&
      shapesOf([node]).length === 0 &&
      !textOf(node).match(MARKS);
    const findFirst = () => this.find((node) => isPhoto(node) || isOnlyPhoto(node)).pop();

    for (let found = findFirst(); found; found = findFirst()) {
      const { node, leaf } = found;
      const firstLine = this.text.indexOf('\n', startOf(node));
      const inner =
        node.type === 'containerDirective' ? childrenOf(node).filter((child) => startOf(child) > firstLine) : [];

      if (inner.length > 0) {
        const kept = this.text.slice(startOf(inner[0]), endOf(inner[inner.length - 1]));

        this.replace(startOf(node), endOf(node), [kept], this.shape(), kept);
      } else if (INLINE_TYPES.includes(node.type)) {
        this.dropInline(startOf(node), endOf(node), leaf, { isForced: true });
      } else {
        this.dropBlock(startOf(node), endOf(node), { isForced: true });
      }
    }
  }

  dropMarks() {
    let whole: DescriptionNode | null = null;
    let wholeAt: number | null = null;

    for (const { node, leaf } of this.find(({ type }) => type === 'text').filter(({ isLinked }) => !isLinked)) {
      const from = startOf(node);

      for (const match of Array.from(this.text.slice(from, endOf(node)).matchAll(MARKS)).reverse()) {
        const start = from + (match.index ?? 0);
        const ids = match[0].match(/src-\d+/g) ?? [];

        if (leaf !== whole) {
          whole = leaf;
          wholeAt = this.dropWhole(leaf);
        }

        const at = wholeAt ?? this.dropInline(start, start + match[0].length, leaf);

        this.citations.push({ ids, at });
      }
    }

    this.citations.reverse();
  }

  takeHashtags(): string[] {
    const source = this.text;
    const found: string[] = [];

    for (const { node } of this.find(({ type }) => type === 'paragraph')) {
      const isLast = source.slice(endOf(node)).trim() === '';

      for (const { start, end } of this.hashtagRuns(node).reverse()) {
        const tags = parseHashtagParagraph(source.slice(start, end), isLast && end === endOf(node) ? 1 : undefined);

        if (tags) {
          const shape = this.shape(`${this.text.slice(0, start)}[[src-0]]${this.text.slice(end)}`);
          const isWhole = start === startOf(node) && end === endOf(node);
          const before = this.text;

          if (isWhole) {
            this.dropBlock(start, end, { shape });
          } else {
            this.dropInline(start, end, node, { shape });
          }

          found.unshift(...(this.text === before ? [] : tags));
        }
      }
    }

    return Array.from(new Set(found.map((tag) => tag.slice(1).replace(/[,，.、]+$/, '')))).filter(Boolean);
  }

  private find(matches: (node: DescriptionNode) => boolean): Found[] {
    const found: Found[] = [];
    const walk = (node: DescriptionNode, leaf: DescriptionNode, isLinked: boolean) => {
      if (matches(node)) {
        found.unshift({ node, leaf, isLinked });
      }

      childrenOf(node).forEach((child) =>
        walk(child, LEAF_TYPES.includes(child.type) ? child : leaf, isLinked || LINK_TYPES.includes(node.type)),
      );
    };
    const root = this.parse(this.text);

    walk(root, root, false);

    return found;
  }

  private hashtagRuns(paragraph: DescriptionNode): { start: number; end: number }[] {
    const runs: { start: number; end: number }[] = [];
    let start = startOf(paragraph);
    let isTagLine = false;

    for (const line of this.text.slice(start, endOf(paragraph)).split('\n')) {
      const end = start + line.length;
      const lineStart = this.text.lastIndexOf('\n', start - 1) + 1;
      const isPlain = childrenOf(paragraph).every(
        (node) => node.type === 'text' || endOf(node) <= start || startOf(node) >= end,
      );
      const isNext = isTagLine;

      isTagLine = isPlain && this.text.slice(lineStart, start).trim() === '' && parseHashtagParagraph(line, 1) !== null;

      if (isTagLine && isNext) {
        runs[runs.length - 1].end = end;
      } else if (isTagLine) {
        runs.push({ start, end });
      }

      start = end + 1;
    }

    return runs;
  }

  /** 표에 바로 붙은 줄은 파서가 표의 행으로 읽어서, 근거 표시뿐이면 줄째 뺀다. */
  private dropWhole(leaf: DescriptionNode): number | null {
    if (leaf.type === 'paragraph' && shapesOf([leaf]).length === 0) {
      return this.dropBlock(startOf(leaf), endOf(leaf));
    }

    const start = this.text.lastIndexOf('\n', startOf(leaf));
    const lineEnd = this.text.indexOf('\n', startOf(leaf));
    const end = lineEnd === -1 ? this.text.length : lineEnd;
    const isRow = leaf.type === 'tableCell' && dropMarks(this.text.slice(startOf(leaf), end)).trim() === '';

    return isRow && this.replace(start, end, [''], this.shape(), null) ? this.lastWord(start) : null;
  }

  private dropBlock(start: number, end: number, { shape = this.shape(), isForced = false } = {}): number {
    const blankLines = /^(?:[ \t]*\n)*/.exec(this.text.slice(end))?.[0] ?? '';
    const isDropped = this.replace(
      start,
      end + blankLines.length,
      ['', blankLines],
      shape,
      isForced ? blankLines : null,
    );

    return isDropped ? this.lastWord(start) : start;
  }

  private dropInline(
    from: number,
    to: number,
    leaf: DescriptionNode,
    { shape = this.shape(), isForced = false } = {},
  ): number {
    const left = this.text.slice(startOf(leaf), from);
    const right = this.text.slice(to, endOf(leaf));
    const before = /\s*$/.exec(left)?.[0] ?? '';
    const after = /^\s*/.exec(right)?.[0] ?? '';
    const isFirst = left.trim() === '';
    let kept = [after || before, before || after, ''];

    if (isFirst) {
      kept = ['', after];
    } else if (right.trim() === '' || (/^[.,!?。|)\]]/.test(right) && !before.includes('\n'))) {
      kept = [after];
    }

    const start = from - before.length;
    const isDropped = this.replace(start, to + after.length, kept, shape, isForced ? kept[0] : null);

    return isDropped && !isFirst ? this.lastWord(start) : from;
  }

  private replace(start: number, end: number, options: string[], shape: string, forced: string | null): boolean {
    const write = (kept: string) => this.text.slice(0, start) + kept + this.text.slice(end);
    const kept = options.find((option) => this.shape(write(option)) === shape) ?? forced;

    if (kept === null) {
      return false;
    }

    this.text = write(kept);
    this.citations = this.citations.map(({ ids, at }) => ({
      ids,
      at: at < end ? Math.min(at, this.lastWord(start)) : at - (end - start) + kept.length,
    }));

    return true;
  }

  private lastWord(before: number): number {
    return this.text.slice(0, before).trimEnd().length - 1;
  }

  private shape(text = this.text): string {
    return JSON.stringify(shapesOf([this.parse(text)]));
  }
}
