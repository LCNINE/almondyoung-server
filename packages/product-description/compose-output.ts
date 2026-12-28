import { SECTION_TITLES, textOf, type Parse } from './description-layout';
import { createProductImageDirective } from './directive';
import type { DraftPhoto, DraftSource } from './draft-source';
import { parseHashtagParagraph } from './hashtag-paragraph';

const HASHTAG_LINE = /^#[^\s#]\S*(\s+#[^\s#]\S*)*\s*$/;
const NEXT = String.raw`(?=([^\s.,!?。|)\]*_~]?))`;
const MARK = String.raw`(?:\[\[src-\d+(?:,[ \t]*src-\d+)*\]\](?!\()|(?<!\[)\[src-\d+\](?!\(|:[ \t]*<?https?:))`;
const MARKER = new RegExp(String.raw`([ \t]*)${MARK}(?:[ \t]*${MARK})*${NEXT}`, 'g');
const PHOTO_CONTAINER = /^[ \t]*:{3,}(product-image[^\n]*\n[\s\S]*?)^[ \t]*:{3,}[ \t]*$/gm;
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
const EMPTY_LINE = /^[\s>*_~#+-]*(?:\d+[.)])?\s*$/;
const BULLET = /^[-*+]\s/;
const NUMBERED = /^\d+[.)]\s/;
const INDENTED = /^(?: {2,}|\t)/;
const MAX_NAME = 20;

type Marker = { ids: string[]; line: number };
type Heading = { level: number; text: string; end: number };
type Headings = Map<number, Heading>;

const isBlank = (line: string | undefined) => (line ?? '').trim() === '';

function readHeadings(lines: string[], parse: Parse): Headings {
  const text = lines.join('\n');
  const lineAt = (offset: number) => text.slice(0, offset).split('\n').length - 1;

  return new Map(
    (parse(text).children ?? [])
      .filter(({ type }) => type === 'heading')
      .map((node) => [
        lineAt(node.position?.start.offset ?? 0),
        { level: node.depth ?? 1, text: textOf(node).trim(), end: lineAt(node.position?.end.offset ?? 0) },
      ]),
  );
}

function isPhotoFree({ level, text }: Heading): boolean {
  return level > 1 && Object.values(SECTION_TITLES).some((title) => title === text);
}

function startOfPhotoFree(headings: Headings, at: number): number | null {
  let level = Infinity;

  for (let index = at; index >= 0; index -= 1) {
    const heading = headings.get(index);

    if (heading && heading.level < level) {
      level = heading.level;

      if (isPhotoFree(heading)) {
        return startOfPhotoFree(headings, index - 1) ?? index;
      }
    }
  }

  return null;
}

function findIndexFrom(lines: string[], start: number, matches: (line: string, index: number) => boolean): number {
  const found = lines.findIndex((line, index) => index >= start && matches(line, index));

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

function appendDirectives(markdown: string, directives: string[], parse: Parse): string {
  if (directives.length === 0) {
    return markdown;
  }

  const lines = markdown.split('\n');
  const [photoFree] = [...readHeadings(lines, parse)].find(([, heading]) => isPhotoFree(heading)) ?? [];

  if (photoFree !== undefined) {
    return insertAt(lines, new Map([[photoFree, directives]])).join('\n');
  }

  // Medusa tsconfig 가 ES2021 이라 findLastIndex 를 쓰면 Medusa 빌드가 깨진다
  let hashtagAt = lines.length - 1;
  while (hashtagAt >= 0 && !HASHTAG_LINE.test(lines[hashtagAt].trim())) {
    hashtagAt--;
  }

  const end = hashtagAt === -1 ? lines.length : hashtagAt;

  return insertAt(lines, new Map([[end, directives]])).join('\n');
}

function remove(text: string, pattern: RegExp): string {
  return text.replace(pattern, (_, blank: string, next: string) => (next ? blank : ''));
}

function dropPhotos(text: string): string {
  return remove(text.replace(PHOTO_CONTAINER, '::$1'), PHOTO_DIRECTIVE);
}

const dropMarks = (text: string) => dropPhotos(remove(text, MARKER));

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

function takeMarkers(source: string[], hasPhotoGaps: boolean): { lines: string[]; markers: Marker[] } {
  const lines: string[] = [];
  const markers: Marker[] = [];
  let isAfterLeftover = false;

  for (const line of source) {
    const ids = [...line.matchAll(MARKER)].flatMap(([mark]) => [...mark.matchAll(/src-\d+/g)].map(([id]) => id));
    const text = dropMarks(line);
    const isLeftover = text !== line && EMPTY_LINE.test(text);
    const isRepeatedBlank = (hasPhotoGaps || isAfterLeftover) && isBlank(text) && isBlank(lines[lines.length - 1]);

    if (!isLeftover && !isRepeatedBlank) {
      lines.push(text);
    }

    isAfterLeftover = isLeftover || (isAfterLeftover && isBlank(text));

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

function endOfText(lines: string[], headings: Headings, at: number): number {
  if (headings.has(at)) {
    return findIndexFrom(lines, at + 1, (_, index) => headings.has(index));
  }

  let start = at;

  while (
    start > 0 &&
    !headings.has(start - 1) &&
    (!isBlank(lines[start - 1]) || INDENTED.test(lines[start]) || isBlank(lines[start]))
  ) {
    start -= 1;
  }

  let end = at + 1;

  while (end < lines.length) {
    const next = findIndexFrom(lines, end, (line) => !isBlank(line));
    const line = lines[next];

    if (line === undefined || headings.has(next) || NUMBERED.test(line)) {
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

function endOfOpening(lines: string[], headings: Headings): number | null {
  const first = findIndexFrom(lines, 0, (line) => !isBlank(line));
  const title = headings.get(first);
  const hasTitle = title?.level === 1;
  const afterTitle = hasTitle ? title.end + 1 : first;
  const quote = findIndexFrom(lines, afterTitle, (line) => !isBlank(line));

  if (lines[quote]?.startsWith('>')) {
    return findIndexFrom(lines, quote, (line) => !line.startsWith('>'));
  }

  return hasTitle ? afterTitle : null;
}

function toDirective({ fileId, kind, content }: DraftPhoto): string {
  const name = dropMarks(content)
    .replace(/[[\]{}<>]/g, '')
    .trim();
  const isName = name.length <= MAX_NAME && !/[\n.!?]/.test(name);

  return createProductImageDirective({ fileId, alt: kind === '옵션색상' && isName ? name : '' });
}

export function finishDraft(
  written: string,
  { photos, sources }: Pick<DraftSource, 'photos' | 'sources'>,
  parse: Parse,
): { markdown: string; keywords: string[] } {
  const draft = written.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, '');
  const text = dropPhotos(draft);
  const { lines: untagged, keywords } = takeHashtags(text);
  const { lines, markers } = takeMarkers(untagged, text !== draft);

  if (lines.every(isBlank)) {
    return { markdown: '', keywords };
  }

  const headings = readHeadings(lines, parse);
  const waiting = new Map(photos.map((photo) => [photo.fileId, photo]));
  const places = new Map<number, DraftPhoto[]>();

  const rank = ({ kind }: DraftPhoto) => (kind === '옵션색상' ? 1 : 0);
  const inOrder = (list: Iterable<DraftPhoto>) =>
    [...list].sort((left, right) => rank(left) - rank(right) || left.order - right.order);
  const cited = markers
    .filter(({ line }) => line >= 0)
    .map((marker) => ({ ...marker, before: startOfPhotoFree(headings, marker.line) }));
  const inTurn = [...cited.filter(({ before }) => before === null), ...cited.filter(({ before }) => before !== null)];

  for (const { ids, line, before } of inTurn) {
    const fileIds = new Set(ids.flatMap((id) => sources.get(id) ?? []));
    const chosen = [...waiting.values()].filter(({ fileId }) => fileIds.has(fileId));
    const hasColor = chosen.some((photo) => rank(photo) === 1);
    const taken = [...waiting.values()].filter((photo) => (rank(photo) === 1 ? hasColor : chosen.includes(photo)));

    if (taken.length > 0) {
      const place = before ?? endOfText(lines, headings, line);

      taken.forEach(({ fileId }) => waiting.delete(fileId));
      places.set(place, [...(places.get(place) ?? []), ...taken]);
    }
  }

  const opening = endOfOpening(lines, headings);
  const main = inOrder(waiting.values()).find(({ kind }) => kind === '제품컷');
  const directives = new Map([...places].map(([line, chosen]) => [line, inOrder(chosen).map(toDirective)]));

  if (main && opening !== null) {
    waiting.delete(main.fileId);
    directives.set(opening, [toDirective(main), ...(directives.get(opening) ?? [])]);
  }

  const rest = inOrder(waiting.values());
  const placed = insertAt(lines, directives).join('\n').trim();
  const others = rest.filter((photo) => rank(photo) === 0).map(toDirective);
  const colors = rest.filter((photo) => rank(photo) === 1).map(toDirective);
  const own = new Set(photos.map(toDirective));
  const markdown = appendDirectives(appendDirectives(placed, others, parse), colors, parse)
    .split('\n')
    .map((line) => (own.delete(line) ? line : dropPhotos(line)))
    .join('\n');

  return { markdown, keywords };
}
