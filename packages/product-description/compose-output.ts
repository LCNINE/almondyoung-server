import { createProductImageDirective } from './directive';
import { type DraftPhoto, type DraftSource, isShowableFile } from './draft-source';
import { parseHashtagParagraph } from './hashtag-paragraph';

const HASHTAG_LINE = /^#[^\s#]\S*(\s+#[^\s#]\S*)*\s*$/;
const FOLDED_HEADING = /자주 묻는 질문|주의사항|FAQ/i;
const MARKER = /[ \t]*(?:\\?\[){2,}([^[\]\n]*)\](?:\\?\])+/g;
const BROKEN_MARKER = /[ \t]*(?:\\?\[){2,}[ \tA-Za-z0-9,]*\]?[ \t]*$/gm;
const SINGLE_MARKER = /^[ \t]*\[([FUC]\d+(?:[ \t]*,[ \t]*[FUC]\d+)*)\][ \t]*$/gm;
const IMAGE_DIRECTIVE = /[ \t]*:{1,3}product-image(?:\[[^\]\n]*\])?(?:\{(?:"[^"\n]*"|'[^'\n]*'|[^}"'\n])*\})?/g;
const EMPTY_LINE = /^[\s>*_~#+-]*(?:\d+[.)])?\s*$/;
const BULLET = /^[-*+]\s/;
const NUMBERED = /^\d+[.)]\s/;
const INDENTED = /^(?: {2,}|\t)/;
const MAX_NAME = 20;

type Marker = { ids: string[]; line: number };

const isBlank = (line: string | undefined) => (line ?? '').trim() === '';

function headingLevel(line: string): number {
  return /^(#{1,6})\s/.exec(line)?.[1].length ?? 0;
}

function findIndexFrom(lines: string[], start: number, matches: (line: string) => boolean): number {
  const found = lines.findIndex((line, index) => index >= start && matches(line));

  return found === -1 ? lines.length : found;
}

function insertAt(lines: string[], places: Map<number, string[]>): string[] {
  const written: string[] = [];

  for (let index = 0; index <= lines.length; index += 1) {
    const inserted = places.get(index);

    if (inserted) {
      while (written.length > 0 && isBlank(written[written.length - 1])) {
        written.pop();
      }

      written.push(...(written.length > 0 ? [''] : []), ...inserted);

      if (index < lines.length && !isBlank(lines[index])) {
        written.push('');
      }
    }

    if (index < lines.length) {
      written.push(lines[index]);
    }
  }

  return written;
}

function appendDirectives(markdown: string, directives: string[]): string {
  if (directives.length === 0) {
    return markdown;
  }

  const lines = markdown.split('\n');
  const folded = lines.findIndex((line) => headingLevel(line) > 1 && FOLDED_HEADING.test(line));

  if (folded !== -1) {
    return insertAt(lines, new Map([[folded, directives]])).join('\n');
  }

  // Medusa tsconfig 가 ES2021 이라 findLastIndex 를 쓰면 Medusa 빌드가 깨진다
  let hashtagAt = lines.length - 1;
  while (hashtagAt >= 0 && !HASHTAG_LINE.test(lines[hashtagAt].trim())) {
    hashtagAt--;
  }

  const end = hashtagAt === -1 ? lines.length : hashtagAt;

  return insertAt(lines, new Map([[end, directives]])).join('\n');
}

function usedFileIds(markdown: string): Set<string> {
  return new Set([...markdown.matchAll(/\bfileId="([^"]+)"/g)].map(([, fileId]) => fileId));
}

/** 본문에 한 번도 안 쓰인 사진을 고른 순서대로 접히는 구역 앞에 덧붙인다. */
export function appendUnusedImages(markdown: string, fileIds: string[]): string {
  const used = usedFileIds(markdown);
  const missing = [...new Set(fileIds)].filter((fileId) => !used.has(fileId));

  return appendDirectives(
    markdown,
    missing.map((fileId) => createProductImageDirective({ fileId, alt: '' })),
  );
}

function dropBrokenPhotos(markdown: string): string {
  return markdown.replace(IMAGE_DIRECTIVE, (directive) => {
    const [, double, single, bare] = /\bfileId=(?:"([^"]*)"|'([^']*)'|([^\s"'}]+))/.exec(directive) ?? [];

    return isShowableFile(double ?? single ?? bare ?? '') ? directive : '';
  });
}

function toPlainMarkers(markdown: string): string {
  return markdown
    .replace(/\[\[[\sA-Za-z0-9,]*\]\]/g, (marker) => marker.replace(/\s+/g, ' '))
    .replace(SINGLE_MARKER, '[[$1]]')
    .replace(BROKEN_MARKER, '')
    .replace(/\\?\[\s*$/, '')
    .replace(/\n[ \t]*\n(?:[ \t]*\n)+/g, '\n\n');
}

function takeHashtags(markdown: string): { lines: string[]; keywords: string[] } {
  const lines: string[] = [];
  const keywords = new Set<string>();
  let run: string[] = [];

  const flush = (next: string) => {
    const isUnderlined = /^\s*(=+|-+)\s*$/.test(next);
    const tags = isUnderlined ? null : parseHashtagParagraph(run.join(' ').replace(MARKER, ' '));

    if (tags) {
      tags.forEach((tag) => keywords.add(tag.slice(1).replace(/[,，.、]+$/, '')));
      lines.push(...run.flatMap((line) => line.match(MARKER) ?? []));
    } else {
      lines.push(...run);
    }

    run = [];
  };

  for (const line of markdown.split('\n')) {
    const tokens = line.replace(MARKER, ' ').trim().split(/\s+/);

    if (tokens.every((token) => /^#[^\s#]+$/.test(token))) {
      run.push(line);
    } else {
      flush(line);
      lines.push(line);
    }
  }

  flush('');

  return { lines, keywords: [...keywords].filter(Boolean) };
}

function takeMarkers(source: string[]): { lines: string[]; markers: Marker[] } {
  const lines: string[] = [];
  const markers: Marker[] = [];

  for (const line of source) {
    const ids: string[] = [];
    const text = line.replace(MARKER, (_, names: string) => {
      ids.push(...[...names.matchAll(/[A-Za-z]+\d+/g)].map(([id]) => id.toUpperCase()));

      return '';
    });

    if (text === line || !EMPTY_LINE.test(text)) {
      lines.push(text);
    }

    if (ids.length > 0) {
      let at = lines.length - 1;

      while (at >= 0 && isBlank(lines[at])) {
        at -= 1;
      }

      markers.push({ ids, line: at });
    }
  }

  return { lines, markers };
}

/** 표시가 있던 글이 끝나는 자리. 목록과 표와 문단은 가운데를 끊지 않고, 번호 단계는 단계마다 끊는다. */
function endOfText(lines: string[], at: number): number {
  if (headingLevel(lines[at]) > 0) {
    return findIndexFrom(lines, at + 1, (line) => headingLevel(line) > 0);
  }

  let start = at;

  while (
    start > 0 &&
    headingLevel(lines[start - 1]) === 0 &&
    (!isBlank(lines[start - 1]) || INDENTED.test(lines[start]) || isBlank(lines[start]))
  ) {
    start -= 1;
  }

  let end = at + 1;

  while (end < lines.length) {
    const next = findIndexFrom(lines, end, (line) => !isBlank(line));
    const line = lines[next];

    if (line === undefined || headingLevel(line) > 0 || NUMBERED.test(line)) {
      break;
    }

    const block = lines.slice(start, end);
    const isList = block.some((item) => BULLET.test(item) || NUMBERED.test(item));
    const continues =
      next === end || (isList && INDENTED.test(line)) || (block.some((item) => BULLET.test(item)) && BULLET.test(line));

    if (!continues) {
      break;
    }

    end = next + 1;
  }

  return end;
}

function isInFoldedSection(lines: string[], at: number): boolean {
  let level = Infinity;

  for (let index = at; index >= 0; index -= 1) {
    const current = headingLevel(lines[index]);

    if (current > 1 && current < level) {
      level = current;

      if (FOLDED_HEADING.test(lines[index])) {
        return true;
      }
    }
  }

  return false;
}

function endOfOpening(lines: string[]): number | null {
  const first = findIndexFrom(lines, 0, (line) => !isBlank(line));
  const hasTitle = headingLevel(lines[first] ?? '') === 1;
  const quote = hasTitle ? findIndexFrom(lines, first + 1, (line) => !isBlank(line)) : first;

  if (lines[quote]?.startsWith('>')) {
    return findIndexFrom(lines, quote, (line) => !line.startsWith('>'));
  }

  return hasTitle ? first + 1 : null;
}

function toDirective({ fileId, kind, content }: DraftPhoto): string {
  const isName = content.length <= MAX_NAME && !/[\n.!?]/.test(content);

  return createProductImageDirective({ fileId, alt: kind === '옵션색상' && isName ? content : '' });
}

/**
 * 모델이 쓴 글을 상품에 넣을 글로 다듬는다. 근거 표시는 사진으로 바꾸거나 지우고,
 * 해시태그 줄은 키워드로 빼고, 근거로 쓰이지 않은 사진도 모두 한 번씩 넣는다.
 */
export function finishDraft(
  written: string,
  { photos, sources }: Pick<DraftSource, 'photos' | 'sources'>,
): { markdown: string; keywords: string[] } {
  const cleaned = toPlainMarkers(dropBrokenPhotos(written.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '')));
  const { lines: untagged, keywords } = takeHashtags(cleaned);
  const { lines, markers } = takeMarkers(untagged);

  if (lines.every(isBlank)) {
    return { markdown: '', keywords };
  }

  const used = usedFileIds(lines.join('\n'));
  const waiting = new Map(photos.filter(({ fileId }) => !used.has(fileId)).map((photo) => [photo.fileId, photo]));
  const places = new Map<number, DraftPhoto[]>();

  const rank = ({ kind }: DraftPhoto) => (kind === '옵션색상' ? 1 : 0);
  const inOrder = (list: DraftPhoto[]) =>
    [...list].sort((left, right) => rank(left) - rank(right) || left.order - right.order);
  const place = (line: number, chosen: DraftPhoto[]) => {
    chosen.forEach(({ fileId }) => waiting.delete(fileId));
    places.set(line, [...(places.get(line) ?? []), ...chosen]);
  };

  for (const { ids, line } of markers.filter((marker) => marker.line >= 0)) {
    const cited = new Set(ids.flatMap((id) => sources.get(id) ?? []));
    const chosen = [...waiting.values()].filter(({ fileId }) => cited.has(fileId));
    const others = chosen.filter((photo) => rank(photo) === 0);
    const takesColors = others.length < chosen.length && !isInFoldedSection(lines, line);
    const colors = takesColors ? [...waiting.values()].filter((photo) => rank(photo) === 1) : [];

    if (others.length + colors.length > 0) {
      place(endOfText(lines, line), [...others, ...colors]);
    }
  }

  const opening = endOfOpening(lines);
  const [main] = inOrder([...waiting.values()]).filter(({ kind }) => kind === '제품컷');
  const directives = new Map([...places].map(([line, chosen]) => [line, inOrder(chosen).map(toDirective)]));

  if (main && opening !== null) {
    waiting.delete(main.fileId);
    directives.set(opening, [toDirective(main), ...(directives.get(opening) ?? [])]);
  }

  const rest = inOrder([...waiting.values()]);
  const placed = insertAt(lines, directives).join('\n').trim();
  const appended = appendUnusedImages(
    placed,
    rest.filter((photo) => rank(photo) === 0).map(({ fileId }) => fileId),
  );

  return { markdown: appendDirectives(appended, rest.filter((photo) => rank(photo) === 1).map(toDirective)), keywords };
}
