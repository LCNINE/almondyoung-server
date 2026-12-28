import { endOf, startOf, textOf, type DescriptionNode, type Parse } from './description-layout';
import { PRODUCT_IMAGE_DIRECTIVE_NAME } from './directive';
import { parseHashtagParagraph } from './hashtag-paragraph';

const MARK = String.raw`(?:\[\[src-\d+(?:,[ \t]*src-\d+)*\]\]|(?<!\[)\[src-\d+\])`;
const MARKS = new RegExp(String.raw`${MARK}(?:\s*${MARK})*`, 'g');
const LINK_TYPES = ['link', 'linkReference'];
const LEAF_TYPES = ['paragraph', 'heading', 'tableCell'];

export type Citation = { ids: string[]; at: number };

type Found = { node: DescriptionNode; leaf: DescriptionNode };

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

/** 근거 표시와 사진을 뺀 글, 링크, 블록의 모양. 빈칸과 줄바꿈의 차이는 보지 않는다. */
function shapeOf(root: DescriptionNode): string {
  const write = (node: DescriptionNode): string => {
    const inner = childrenOf(node).map(write).join('');

    if (node.type === 'text') {
      return (node.value ?? '').replace(/\s+/g, '');
    }

    if (isPhoto(node)) {
      return node.type === 'containerDirective' ? inner : '';
    }

    const own = JSON.stringify({ ...node, children: undefined, position: undefined, spread: undefined });

    return `\uE000${node.type}${own}\uE000${inner}\uE001`;
  };

  return dropMarks(write(root))
    .replace(/\uE000break[^\uE000]*\uE000\uE001(?=\uE001)/g, '')
    .replace(/\uE000paragraph[^\uE000]*\uE000\uE001/g, '');
}

/** 뒤에서부터 하나씩 빼 보고, 빼서 남은 글의 모양이 달라지면 그 자리는 그대로 둔다. */
class Draft {
  citations: Citation[] = [];

  constructor(
    public text: string,
    private readonly parse: Parse,
  ) {}

  dropPhotos() {
    const containers = this.find(
      (node) => node.type === 'containerDirective' && isPhoto(node) && childrenOf(node).length > 0,
    );

    for (const { node } of containers) {
      const children = childrenOf(node);
      const inner = this.text.slice(startOf(children[0]), endOf(children[children.length - 1]));

      this.replace(startOf(node), endOf(node), [inner], this.shape());
    }

    for (const { node, leaf } of this.find(isPhoto)) {
      if (node.type === 'textDirective') {
        this.dropInline(startOf(node), endOf(node), leaf);
      } else {
        this.dropBlock(startOf(node), endOf(node));
      }
    }
  }

  dropMarks() {
    for (const { node, leaf } of this.find(({ type }) => type === 'text')) {
      const from = startOf(node);

      for (const match of Array.from(this.text.slice(from, endOf(node)).matchAll(MARKS)).reverse()) {
        const start = from + (match.index ?? 0);
        const ids = match[0].match(/src-\d+/g) ?? [];
        const isWhole = leaf.type === 'paragraph' && dropMarks(textOf(leaf)).trim() === '';
        const at = isWhole
          ? this.dropBlock(startOf(leaf), endOf(leaf))
          : this.dropInline(start, start + match[0].length, leaf);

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
          const shape = shapeOf(this.parse(`${this.text.slice(0, start)}[[src-0]]${this.text.slice(end)}`));
          const isWhole = start === startOf(node) && end === endOf(node);
          const before = this.text;

          if (isWhole) {
            this.dropBlock(start, end, shape);
          } else {
            this.dropInline(start, end, node, shape);
          }

          found.unshift(...(this.text === before ? [] : tags));
        }
      }
    }

    return Array.from(new Set(found.map((tag) => tag.slice(1).replace(/[,，.、]+$/, '')))).filter(Boolean);
  }

  private find(matches: (node: DescriptionNode) => boolean): Found[] {
    const found: Found[] = [];
    const walk = (node: DescriptionNode, leaf: DescriptionNode) => {
      if (matches(node)) {
        found.unshift({ node, leaf });
      }

      if (!LINK_TYPES.includes(node.type)) {
        childrenOf(node).forEach((child) => walk(child, LEAF_TYPES.includes(child.type) ? child : leaf));
      }
    };
    const root = this.parse(this.text);

    walk(root, root);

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

  private dropBlock(start: number, end: number, shape = this.shape()): number {
    const blankLines = /^(?:[ \t]*\n)*/.exec(this.text.slice(end))?.[0] ?? '';
    const isDropped = this.replace(start, end + blankLines.length, ['', blankLines], shape);

    return isDropped ? this.lastWord(start) : start;
  }

  private dropInline(from: number, to: number, leaf: DescriptionNode, shape = this.shape()): number {
    const left = this.text.slice(startOf(leaf), from);
    const right = this.text.slice(to, endOf(leaf));
    const before = /\s*$/.exec(left)?.[0] ?? '';
    const after = /^\s*/.exec(right)?.[0] ?? '';
    const isFirst = left.trim() === '';
    let kept = [after || before, before || after, ''];

    if (isFirst) {
      kept = ['', after];
    } else if (right.trim() === '' || /^[.,!?。|)\]]/.test(right)) {
      kept = [after];
    }

    const start = from - before.length;
    const isDropped = this.replace(start, to + after.length, kept, shape);

    return isDropped && !isFirst ? this.lastWord(start) : from;
  }

  private replace(start: number, end: number, options: string[], shape: string): boolean {
    for (const kept of options) {
      const next = this.text.slice(0, start) + kept + this.text.slice(end);

      if (shapeOf(this.parse(next)) === shape) {
        this.text = next;
        this.citations = this.citations.map(({ ids, at }) => ({
          ids,
          at: at < end ? Math.min(at, this.lastWord(start)) : at - (end - start) + kept.length,
        }));

        return true;
      }
    }

    return false;
  }

  private lastWord(before: number): number {
    return this.text.slice(0, before).trimEnd().length - 1;
  }

  private shape(): string {
    return shapeOf(this.parse(this.text));
  }
}
