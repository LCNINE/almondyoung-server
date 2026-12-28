import { endOf, startOf, type DescriptionNode, type Parse } from './description-layout';
import { parseHashtagParagraph } from './hashtag-paragraph';

const NEXT = String.raw`(?=([^\s.,!?。|)\]*_~]?))`;
const MARK = String.raw`(?:\[\[src-\d+(?:,[ \t]*src-\d+)*\]\]|(?<!\[)\[src-\d+\])`;
const MARKER = new RegExp(String.raw`([ \t]*)${MARK}(?:[ \t]*${MARK})*${NEXT}`, 'g');
const PHOTO_CONTAINER = /^[ \t]*:{3,}product-image[^\n]*\n[\s\S]*?^[ \t]*:{3,}[ \t]*$/gm;
const GAP = String.raw`(?:[ \t]*\n[ \t]*(?=(?:fileId|alt)[ \t]*=|\})|[ \t]+)`;
const ATTRIBUTE = String.raw`[\w:.#-]+(?:[ \t]*=[ \t]*(?:"[^"\n]*"|'[^'\n]*'|[^\s"'}]+))?`;
const PHOTO_VALUE = String.raw`(?:fileId|alt)[ \t]*=[ \t]*(?:"[^"{\n]*"|'[^'{\n]*')`;
const PHOTO_DIRECTIVE = new RegExp(
  String.raw`([ \t]*)\\?:+product-image(?:\[[^\]\n]*\])?(?:${[
    String.raw`\{${GAP}?(?:${ATTRIBUTE}(?:${GAP}|(?=\})))*\}`,
    String.raw`\{[^{}\n]*\}`,
    String.raw`\{${GAP}?(?:${PHOTO_VALUE}${GAP}?)*(?:fileId[ \t]*=[ \t]*["']?[\w-]*|alt[ \t]*=[ \t]*["']?)?`,
  ].join('|')})?${NEXT}`,
  'g',
);

const LITERAL_TYPES = ['code', 'inlineCode', 'definition'];
const LINK_TYPES = ['link', 'linkReference'];
const LEAF_TYPES = ['paragraph', 'heading', 'tableCell'];
const WRAPPER_TYPES = ['strong', 'emphasis', 'delete'];
const NESTING_TYPES = ['root', 'list', 'listItem', 'blockquote', 'containerDirective', 'footnoteDefinition'];
const EMPTIABLE_TYPES = ['list', 'listItem', 'blockquote', 'paragraph', 'heading'];

/** 근거 번호와 그 번호가 가리키는 글자의 자리 */
export type Citation = { ids: string[]; at: number };

type Mark = { ids: string[]; start: number; leaf: DescriptionNode };

const childrenOf = (node: DescriptionNode) => node.children ?? [];
const withDescendants = (node: DescriptionNode): DescriptionNode[] => [
  node,
  ...childrenOf(node).flatMap(withDescendants),
];

export function dropMarks(text: string): string {
  return text.replace(MARKER, (_, blank: string, next: string) => (next ? blank : ''));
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
  const { keywords, ...first } = new Sweep(written, parse).run([], true);
  let previous = written;
  let current = first;

  while (current.markdown !== previous) {
    previous = current.markdown;
    current = new Sweep(previous, parse).run(current.citations, false);
  }

  const start = /^(?:[ \t]*\n)*/.exec(previous)?.[0].length ?? 0;

  return {
    markdown: previous.slice(start).trimEnd(),
    citations: current.citations.map(({ ids, at }) => ({ ids, at: at - start })),
    keywords,
  };
}

class Sweep {
  private readonly root: DescriptionNode;
  /** 지울 표시가 차지한 글자 */
  private readonly covered: boolean[];
  /** 표시와 함께 없앨 줄까지 더한 글자 */
  private readonly gone: boolean[];
  private readonly newLines = new Set<number>();
  private readonly marks: Mark[] = [];

  constructor(
    private readonly source: string,
    parse: Parse,
  ) {
    this.root = parse(source);
    this.covered = new Array<boolean>(source.length).fill(false);
    this.gone = new Array<boolean>(source.length).fill(false);
  }

  run(before: Citation[], takesHashtags: boolean): { markdown: string; citations: Citation[]; keywords: string[] } {
    const keywords = takesHashtags ? this.coverHashtags() : [];

    this.coverPhotos();
    this.coverMarks(this.root, this.root, false);
    this.dropEmptied(this.root);
    this.dropEmptiedLines();
    this.covered.forEach((isCovered, at) => (this.gone[at] ||= isCovered));

    const kept = [
      ...before.map(({ ids, at }) => ({ ids, at: this.lastKept(at, 0) })),
      ...this.marks.map(({ ids, start, leaf }) => ({ ids, at: this.anchorOf(start, leaf) })),
    ];
    const { markdown, moved } = this.write();

    return {
      markdown,
      citations: kept.flatMap(({ ids, at }) => (at === null ? [] : { ids, at: moved[at] })),
      keywords,
    };
  }

  private coverMarks(node: DescriptionNode, leaf: DescriptionNode, isFollowed: boolean) {
    if (LINK_TYPES.includes(node.type)) {
      return;
    }

    if (node.type === 'text') {
      const from = startOf(node);

      for (const match of this.source.slice(from, endOf(node)).matchAll(MARKER)) {
        const [mark, blank, next] = match;
        const start = from + (match.index ?? 0);
        const end = start + mark.length;
        const keepsBlank = Boolean(next) || (isFollowed && end === endOf(node));

        this.covered.fill(true, keepsBlank ? start + blank.length : start, end);
        this.marks.push({ ids: mark.match(/src-\d+/g) ?? [], start, leaf });
      }

      return;
    }

    const children = childrenOf(node);
    const inner = LEAF_TYPES.includes(node.type) ? node : leaf;

    children.forEach((child, index) => {
      const next = children[index + 1];

      this.coverMarks(child, inner, next !== undefined && next.type !== 'break');
    });

    if (WRAPPER_TYPES.includes(node.type) && this.isEmpty(startOf(children[0]), endOf(children[children.length - 1]))) {
      const end = endOf(node);
      let start = startOf(node);

      while (/^[\s.,!?。|)\]*_~]?$/.test(this.source[end] ?? '') && /[ \t]/.test(this.source[start - 1] ?? '')) {
        start -= 1;
      }

      this.covered.fill(true, start, end);
    }
  }

  private coverPhotos() {
    const literals = withDescendants(this.root).filter(({ type }) => LITERAL_TYPES.includes(type));
    const isLiteral = (at: number) => literals.some((node) => startOf(node) <= at && at < endOf(node));

    for (const match of this.source.matchAll(PHOTO_DIRECTIVE)) {
      const [directive, blank, next] = match;
      const start = (match.index ?? 0) + blank.length;

      if (!isLiteral(start)) {
        this.covered.fill(true, next ? start : start - blank.length, start - blank.length + directive.length);
      }
    }

    for (const match of this.source.matchAll(PHOTO_CONTAINER)) {
      const end = (match.index ?? 0) + match[0].length;
      const closing = this.lineStart(end);

      if (!isLiteral(match.index ?? 0) && !isLiteral(closing)) {
        this.covered.fill(true, closing, end);
      }
    }
  }

  private coverHashtags(): string[] {
    const keywords = new Set<string>();

    for (const paragraph of withDescendants(this.root).filter(({ type }) => type === 'paragraph')) {
      let run: { start: number; end: number } | null = null;

      const flush = () => {
        if (run) {
          const { start, end } = run;
          const isLast = this.source.slice(end).replace(MARKER, '').trim() === '';
          const tags = parseHashtagParagraph(
            this.source.slice(start, end).replace(MARKER, ' '),
            isLast ? 1 : undefined,
          );

          if (tags) {
            tags.forEach((tag) => keywords.add(tag.slice(1).replace(/[,，.、]+$/, '')));
            this.covered.fill(true, start, end);
          }
        }

        run = null;
      };

      for (let start = startOf(paragraph); start < endOf(paragraph); start = this.lineEnd(start) + 1) {
        const end = Math.min(this.lineEnd(start), endOf(paragraph));

        if (this.isHashtagLine(paragraph, start, end)) {
          run = { start: run === null ? start : run.start, end };
        } else {
          flush();
        }
      }

      flush();
    }

    return [...keywords].filter(Boolean);
  }

  private isHashtagLine(paragraph: DescriptionNode, start: number, end: number): boolean {
    const tokens = this.source.slice(start, end).replace(MARKER, ' ').trim().split(/\s+/);

    return (
      this.source.slice(this.lineStart(start), start).trim() === '' &&
      tokens.every((token) => /^#[^\s#]+$/.test(token)) &&
      childrenOf(paragraph).every((node) => node.type === 'text' || endOf(node) <= start || startOf(node) >= end)
    );
  }

  private dropEmptied(parent: DescriptionNode) {
    const children = childrenOf(parent);

    children.forEach((node, index) => {
      const isTouched = this.covered.slice(startOf(node), endOf(node)).some(Boolean);

      if (isTouched && this.isEmptied(node)) {
        this.dropBlock(node, children[index - 1], children[index + 1]);
      } else if (NESTING_TYPES.includes(node.type)) {
        this.dropEmptied(node);
      } else if (LEAF_TYPES.includes(node.type)) {
        this.trimLeaf(node);
      }
    });
  }

  private isEmptied(node: DescriptionNode): boolean {
    const children = childrenOf(node);
    const isRuled =
      node.type === 'heading' &&
      this.source[endOf(node) - 1] === '-' &&
      this.source.slice(startOf(node), endOf(node)).includes('\n');

    return (
      this.isEmpty(startOf(node), endOf(node)) ||
      (EMPTIABLE_TYPES.includes(node.type) &&
        !isRuled &&
        children.length > 0 &&
        children.every((child) => this.isEmptied(child)))
    );
  }

  private dropBlock(node: DescriptionNode, before: DescriptionNode | undefined, after: DescriptionNode | undefined) {
    const start = this.lineStart(startOf(node));
    const prefix = this.source.slice(start, startOf(node));

    if (!/^[ \t>]*$/.test(prefix)) {
      this.gone.fill(true, startOf(node), after ? startOf(after) : endOf(node));

      return;
    }

    const blank = prefix.includes('>') ? /^[ \t>]*$/ : /^[ \t]*$/;
    const isBlankLine = (at: number) => blank.test(this.source.slice(at, this.lineEnd(at)));
    let above = start;

    do {
      above = above === 0 ? 0 : this.lineStart(above - 1);
    } while (above > 0 && this.gone[above]);

    const isAfterBlank = start === 0 || this.gone[above] || isBlankLine(above);
    let end = this.lineEnd(endOf(node)) + 1;

    if (!isAfterBlank && before?.type === 'paragraph' && end < this.source.length && !isBlankLine(end)) {
      this.newLines.add(start);
    }

    while (isAfterBlank && end < this.source.length && isBlankLine(end)) {
      end = this.lineEnd(end) + 1;
    }

    this.gone.fill(true, start, end);
  }

  private trimLeaf(leaf: DescriptionNode) {
    const first = this.firstLeft(startOf(leaf), endOf(leaf));

    if (first !== null && this.source.slice(startOf(leaf), first).includes('\n')) {
      this.gone.fill(true, startOf(leaf), first);
    }

    const children = childrenOf(leaf);
    const last = children.length - 1 - [...children].reverse().findIndex((node) => !this.isEmptied(node));

    if (children[last]?.type === 'break' && last < children.length - 1) {
      this.covered.fill(true, startOf(children[last]), this.lineEnd(startOf(children[last])));
    }

    if (leaf.type !== 'paragraph') {
      return;
    }

    for (let at = this.lineEnd(startOf(leaf)) + 1; at < endOf(leaf); at = this.lineEnd(at) + 1) {
      const left = this.leftOf(at, this.lineEnd(at));

      if (left.length < this.lineEnd(at) - at && /^[ \t]*(-+|=+)[ \t]*$/.test(left)) {
        this.newLines.add(at);
      }
    }
  }

  private dropEmptiedLines() {
    for (let start = 0; start < this.source.length; start = this.lineEnd(start) + 1) {
      const end = this.lineEnd(start);
      const isTouched = this.covered
        .slice(start, end)
        .some((isCovered, index) => isCovered && !this.gone[start + index]);

      if (isTouched && this.isEmpty(start, end)) {
        this.gone.fill(true, start, Math.min(end + 1, this.source.length));
      }
    }
  }

  private anchorOf(start: number, leaf: DescriptionNode): number | null {
    const isLeft = this.lastKept(endOf(leaf) - 1, startOf(leaf)) !== null;

    if (!isLeft) {
      return this.lastKept(start, 0);
    }

    return this.lastKept(start, startOf(leaf)) ?? this.lastKept(endOf(leaf) - 1, startOf(leaf));
  }

  private lastKept(from: number, floor: number): number | null {
    for (let at = from; at >= floor; at -= 1) {
      if (!this.gone[at] && !this.isBlankAt(at)) {
        return at;
      }
    }

    return null;
  }

  private write(): { markdown: string; moved: number[] } {
    const moved: number[] = [];
    let markdown = '';

    for (let at = 0; at < this.source.length; at += 1) {
      if (this.newLines.has(at)) {
        markdown += '\n';
      }

      moved.push(markdown.length);
      markdown += this.gone[at] ? '' : this.source[at];
    }

    return { markdown, moved };
  }

  private leftOf(start: number, end: number): string {
    return this.source
      .slice(start, end)
      .split('')
      .filter((_, index) => !this.covered[start + index])
      .join('');
  }

  private firstLeft(start: number, end: number): number | null {
    for (let at = start; at < end; at += 1) {
      if (!this.covered[at] && !this.isBlankAt(at)) {
        return at;
      }
    }

    return null;
  }

  private isEmpty(start: number, end: number): boolean {
    return this.firstLeft(start, end) === null;
  }

  private isBlankAt(at: number): boolean {
    const char = this.source[at];

    return /\s/.test(char) || (char === '>' && /^[ \t>]*$/.test(this.source.slice(this.lineStart(at), at)));
  }

  private lineStart(at: number): number {
    return at === 0 ? 0 : this.source.lastIndexOf('\n', at - 1) + 1;
  }

  private lineEnd(at: number): number {
    const end = this.source.indexOf('\n', at);

    return end === -1 ? this.source.length : end;
  }
}
