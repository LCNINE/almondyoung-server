import { cleanDraft, dropComments, dropMarks } from './clean-draft';
import { endOf, SECTION_TITLES, startOf, textOf, type DescriptionNode, type Parse } from './description-layout';
import { createProductImageDirective, PRODUCT_IMAGE_DIRECTIVE_NAME, readProductImage } from './directive';
import type { DraftPhoto, DraftSource } from './draft-source';

const MAX_NAME = 20;

const isBlank = (line: string | undefined) => (line ?? '').trim() === '';
const isHeading = (node: DescriptionNode) => node.type === 'heading';
const levelOf = (node: DescriptionNode) => node.depth ?? 1;

function isPhotoFree(node: DescriptionNode): boolean {
  const text = textOf(node).trim();

  return isHeading(node) && levelOf(node) > 1 && Object.values(SECTION_TITLES).some((title) => title === text);
}

function photoFreeAround(nodes: DescriptionNode[], at: number): number | null {
  let level = Infinity;

  for (let index = at; index >= 0; index -= 1) {
    const node = nodes[index];

    if (isHeading(node) && levelOf(node) < level) {
      level = levelOf(node);

      if (isPhotoFree(node)) {
        return photoFreeAround(nodes, index - 1) ?? index;
      }
    }
  }

  return null;
}

function insertAt(lines: string[], places: Map<number, string[]>): string {
  const written: string[] = [];

  for (let index = 0; index <= lines.length; index += 1) {
    const inserted = places.get(index);

    if (inserted) {
      written.push(...(isBlank(written[written.length - 1]) ? [] : ['']), ...inserted);

      if (index < lines.length && !isBlank(lines[index])) {
        written.push('');
      }
    }

    if (index < lines.length) {
      written.push(lines[index]);
    }
  }

  return written.join('\n');
}

/** 사진을 넣을 자리를 문서에서 찾는다. 자리는 줄 번호다. */
class Places {
  readonly lines: string[];
  private readonly nodes: DescriptionNode[];
  private readonly isOpenEnded: boolean;

  constructor(
    private readonly markdown: string,
    parse: Parse,
  ) {
    this.lines = markdown.split('\n');
    this.nodes = parse(markdown).children ?? [];
    this.isOpenEnded = parse(`${markdown}\n\n***`).children?.length === this.nodes.length;
  }

  isInPhotoFree(at: number): boolean {
    return photoFreeAround(this.nodes, this.indexAt(at)) !== null;
  }

  around(at: number): number {
    const index = this.indexAt(at);
    const photoFree = photoFreeAround(this.nodes, index);

    if (photoFree !== null) {
      return this.lineAt(startOf(this.nodes[photoFree]));
    }

    if (isHeading(this.nodes[index])) {
      const next = this.nodes.slice(index + 1).find(isHeading);

      return next ? this.lineAt(startOf(next)) : this.end();
    }

    const items = this.nodes[index].ordered ? (this.nodes[index].children ?? []) : [];
    const item = items.find((_, order) => items[order + 1] !== undefined && startOf(items[order + 1]) > at);

    return item ? this.lineAfter(item) : this.afterText(index);
  }

  opening(): number | null {
    const [first, second] = this.nodes;
    const hasTitle = isHeading(first) && levelOf(first) === 1;
    const quote = hasTitle ? second : first;

    if (quote?.type === 'blockquote') {
      return this.lineAfter(quote);
    }

    return hasTitle ? this.lineAfter(first) : null;
  }

  last(): number {
    const photoFree = this.nodes.find(isPhotoFree);

    return photoFree ? this.lineAt(startOf(photoFree)) : this.end();
  }

  private afterText(index: number): number {
    const next = this.nodes[index + 1];
    const end = this.lineAfter(this.nodes[index]);

    if (next && !isHeading(next) && !next.ordered && this.lineAt(startOf(next)) === end) {
      return this.afterText(index + 1);
    }

    return next ? end : this.end();
  }

  /** 마지막 블록이 닫히지 않았으면 그 뒤에 쓴 것도 블록 안의 글이 되므로 블록 앞을 끝으로 본다. */
  private end(): number {
    return this.isOpenEnded ? this.lineAt(startOf(this.nodes[this.nodes.length - 1])) : this.lines.length;
  }

  private indexAt(at: number): number {
    const after = this.nodes.findIndex((node) => startOf(node) > at);

    return (after === -1 ? this.nodes.length : after) - 1;
  }

  private lineAt(offset: number): number {
    return this.markdown.slice(0, offset).split('\n').length - 1;
  }

  private lineAfter(node: DescriptionNode): number {
    return this.lineAt(endOf(node)) + 1;
  }
}

function append(markdown: string, directives: string[], parse: Parse): string {
  if (directives.length === 0) {
    return markdown;
  }

  const places = new Places(markdown, parse);

  return insertAt(places.lines, new Map([[places.last(), directives]]));
}

function toDirective({ fileId, kind, content }: DraftPhoto): string {
  const name = dropMarks(content)
    .replace(/[[\]{}<>]/g, '')
    .trim();
  const isName = name.length <= MAX_NAME && !/[\n.!?]/.test(name);

  return createProductImageDirective({ fileId, alt: kind === '옵션색상' && isName ? name : '' });
}

function isShowable({ fileId }: DraftPhoto): boolean {
  return readProductImage({ name: PRODUCT_IMAGE_DIRECTIVE_NAME, attributes: { fileId } }) !== null;
}

function takeOffFence(source: string, parse: Parse): string {
  const [only, ...others] = parse(source).children ?? [];
  const isFenced = only?.type === 'code' && /^(?:`{3}|~{3})/.test(source.slice(startOf(only)));

  return isFenced && others.length === 0 ? (only.value ?? '') : source;
}

export function finishDraft(
  written: string,
  { photos, sources }: Pick<DraftSource, 'photos' | 'sources'>,
  parse: Parse,
): { markdown: string; keywords: string[]; unplaced: string[] } {
  const answer = takeOffFence(dropComments(written.replace(/\r\n?/g, '\n'), parse), parse);
  const draft = dropComments(answer, parse);
  const { markdown: text, citations, keywords } = cleanDraft(draft, parse);

  if (isBlank(text)) {
    return { markdown: '', keywords, unplaced: photos.map(({ fileId }) => fileId) };
  }

  const document = new Places(text, parse);
  const waiting = new Map(photos.filter(isShowable).map((photo) => [photo.fileId, photo]));
  const places = new Map<number, DraftPhoto[]>();

  const rank = ({ kind }: DraftPhoto) => (kind === '옵션색상' ? 1 : 0);
  const inOrder = (list: Iterable<DraftPhoto>) =>
    [...list].sort((left, right) => rank(left) - rank(right) || left.order - right.order);
  const inTurn = [
    ...citations.filter(({ at }) => !document.isInPhotoFree(at)),
    ...citations.filter(({ at }) => document.isInPhotoFree(at)),
  ];

  for (const { ids, at } of inTurn) {
    const fileIds = new Set(ids.flatMap((id) => sources.get(id) ?? []));
    const chosen = [...waiting.values()].filter(({ fileId }) => fileIds.has(fileId));
    const hasColor = chosen.some((photo) => rank(photo) === 1);
    const taken = [...waiting.values()].filter((photo) => (rank(photo) === 1 ? hasColor : chosen.includes(photo)));

    if (taken.length > 0) {
      const place = document.around(at);

      taken.forEach(({ fileId }) => waiting.delete(fileId));
      places.set(place, [...(places.get(place) ?? []), ...taken]);
    }
  }

  const opening = document.opening();
  const main = inOrder(waiting.values()).find(({ kind }) => kind === '제품컷');
  const directives = new Map([...places].map(([line, chosen]) => [line, inOrder(chosen).map(toDirective)]));

  if (main && opening !== null) {
    waiting.delete(main.fileId);
    directives.set(opening, [toDirective(main), ...(directives.get(opening) ?? [])]);
  }

  const rest = inOrder(waiting.values());
  const others = rest.filter((photo) => rank(photo) === 0).map(toDirective);
  const colors = rest.filter((photo) => rank(photo) === 1).map(toDirective);
  const placed = insertAt(document.lines, directives);

  const markdown = append(append(placed, others, parse), colors, parse);
  const shown = new Set((parse(markdown).children ?? []).map((node) => readProductImage(node)?.fileId));

  return { markdown, keywords, unplaced: photos.map(({ fileId }) => fileId).filter((fileId) => !shown.has(fileId)) };
}
