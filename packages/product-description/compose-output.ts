import { SECTION_TITLES } from './description-layout';
import { createProductImageDirective } from './directive';
import type { DraftPhoto, DraftSource } from './draft-source';
import { parseHashtagParagraph } from './hashtag-paragraph';

const HASHTAG_LINE = /^#[^\s#]\S*(\s+#[^\s#]\S*)*\s*$/;
const NEXT = String.raw`(?=([^\s.,!?。|)\]*_~]?))`;
const OPEN_MARK = '\uE000';
const CLOSE_MARK = '\uE001';
const MARK = `${OPEN_MARK}[^${CLOSE_MARK}]*${CLOSE_MARK}`;
const MARKER = new RegExp(String.raw`([ \t]*)${MARK}(?:[ \t]*${MARK})*${NEXT}`, 'g');
const ID = String.raw`src-\d+(?![\w/-]|\.\w)`;
const MARK_START = new RegExp(String.raw`(?:\\?\[[ \t]*)*${ID}`, 'g');
const MARK_TOKEN = new RegExp(String.raw`${ID}|\\?[[\]]|[ \t]+|,|\n(?![ \t]*\n)`, 'y');
const CUT_START = /(?:\\?\[)+[ \t]*(?:s|sr|src|src-)?\s*$/;
const CUT_ID = /^(?:s|sr|src|src-)\s*$/;
const LINK_ADDRESS = /\]\((?:\\.|[^()\\]|\((?:\\.|[^()\\])*\))*\)/g;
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
const NOT_A_PARAGRAPH = /^(?: {4}| {0,3}(?:[>|]|[-*+]\s|\d+[.)]\s|#{1,6}\s|([-*_=])[ \t]*(?:\1[ \t]*)*$))/;
const MAX_NAME = 20;

type Marker = { ids: string[]; line: number };
type Heading = { level: number; text: string };

const isBlank = (line: string | undefined) => (line ?? '').trim() === '';

function readHeading(lines: string[], at: number): Heading | null {
  const line = lines[at] ?? '';
  const [, marks, title] = /^ {0,3}(#{1,6})(?:[ \t]+(.*))?$/.exec(line) ?? [];

  if (marks) {
    return { level: marks.length, text: (title ?? '').replace(/[ \t]+#+[ \t]*$/, '') };
  }

  const [, underline] = /^ {0,3}(=+|-+)[ \t]*$/.exec(lines[at + 1] ?? '') ?? [];
  const startsHere = isBlank(lines[at - 1]) || /^ {0,3}#{1,6}\s/.test(lines[at - 1]);

  return underline && startsHere && !isBlank(line) && !NOT_A_PARAGRAPH.test(line)
    ? { level: underline.startsWith('=') ? 1 : 2, text: line }
    : null;
}

const isHeading = (lines: string[], at: number) => readHeading(lines, at) !== null;

function isPhotoFree({ level, text }: Heading): boolean {
  const title = text
    .replace(LINK_ADDRESS, '')
    .replace(/[*_~`\\[\]]/g, '')
    .trim();

  return level > 1 && Object.values(SECTION_TITLES).some((known) => known === title);
}

function startOfPhotoFree(lines: string[], at: number): number | null {
  let level = Infinity;

  for (let index = at; index >= 0; index -= 1) {
    const heading = readHeading(lines, index);

    if (heading && heading.level < level) {
      level = heading.level;

      if (isPhotoFree(heading)) {
        return startOfPhotoFree(lines, index - 1) ?? index;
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

function appendDirectives(markdown: string, directives: string[]): string {
  if (directives.length === 0) {
    return markdown;
  }

  const lines = markdown.split('\n');
  const photoFree = lines.findIndex((_, index) => {
    const heading = readHeading(lines, index);

    return heading !== null && isPhotoFree(heading);
  });

  if (photoFree !== -1) {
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

const dropPairs = (text: string) => text.replace(/\[[^[\]]*\]/g, '');

function endOfMark(text: string, start: number): number {
  const isBare = text.startsWith('src', start);
  const token = new RegExp(MARK_TOKEN);
  let depth = 0;
  let end = start;
  token.lastIndex = start;

  for (let found = token.exec(text); found; found = token.exec(text)) {
    const [part] = found;
    const isOpening = part.endsWith('[');
    const isClosing = part.endsWith(']');

    if ((isBare && isOpening) || (isClosing && depth === 0)) {
      break;
    }

    depth += Number(isOpening) - Number(isClosing);

    if (isClosing || part.startsWith('src') || (part === ',' && depth > 0)) {
      end = token.lastIndex;
    }

    if (isClosing && depth === 0) {
      const line = text.slice(text.lastIndexOf('\n', start) + 1, start);
      const [extra] = /^(?:\\?\])*/.exec(text.slice(end)) ?? [''];

      return dropPairs(line).includes('[') ? end : end + extra.length;
    }
  }

  return depth > 0 && CUT_ID.test(text.slice(end).trim()) ? text.length : end;
}

function countOuterBrackets(text: string, start: number, end: number): number {
  const count = (part: string, bracket: string) => part.split(bracket).length - 1;
  const mark = text.slice(start, end);
  const [restOfLine] = text.slice(end).split('\n');

  return Math.max(0, Math.min(count(mark, '[') - count(mark, ']'), count(dropPairs(restOfLine), ']')));
}

function toPlainMarks(written: string, known: Set<string>): string {
  const text = written.replace(/[\uE000\uE001]/g, '');
  let plain = '';
  let at = 0;

  for (const { 0: opened, index = 0 } of text.matchAll(MARK_START)) {
    const isInWord = opened.startsWith('src') && /[^\s,|*(가-힣]/.test(text[index - 1] ?? '');

    if (index < at || isInWord) {
      continue;
    }

    const end = endOfMark(text, index);
    const mark = text.slice(index, end);
    const ids = [...mark.matchAll(/src-\d+/g)].map(([id]) => id).filter((id) => known.has(id));

    if (ids.length > 0) {
      const outer = countOuterBrackets(text, index, end);
      const [kept] = new RegExp(String.raw`^(?:\\?\[){${outer}}`).exec(mark) ?? [''];
      const [blank] = (outer > 0 && /^[ \t]*/.exec(text.slice(end))) || [''];

      plain += text.slice(at, index) + kept + OPEN_MARK + ids.join(',') + CLOSE_MARK;
      at = end + blank.length;
    }
  }

  return plain + text.slice(at);
}

function dropMarks(text: string, known: Set<string>): string {
  return dropPhotos(remove(toPlainMarks(text, known), MARKER));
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
    const ids = [...line.matchAll(MARKER)].flatMap(([mark]) => [...mark.matchAll(/src-\d+/g)].map(([id]) => id));
    const text = dropPhotos(remove(line, MARKER));
    const isLeftover = text !== line && EMPTY_LINE.test(text);
    const isRepeatedBlank = isBlank(text) && isBlank(lines[lines.length - 1]);

    if (!isLeftover && !isRepeatedBlank) {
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

function endOfText(lines: string[], at: number): number {
  if (isHeading(lines, at)) {
    return findIndexFrom(lines, at + 1, (_, index) => isHeading(lines, index));
  }

  let start = at;

  while (
    start > 0 &&
    !isHeading(lines, start - 1) &&
    (!isBlank(lines[start - 1]) || INDENTED.test(lines[start]) || isBlank(lines[start]))
  ) {
    start -= 1;
  }

  let end = at + 1;

  while (end < lines.length) {
    const next = findIndexFrom(lines, end, (line) => !isBlank(line));
    const line = lines[next];

    if (line === undefined || isHeading(lines, next) || NUMBERED.test(line)) {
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

function endOfOpening(lines: string[]): number | null {
  const first = findIndexFrom(lines, 0, (line) => !isBlank(line));
  const hasTitle = readHeading(lines, first)?.level === 1;
  const isUnderlined = hasTitle && !lines[first].trim().startsWith('#');
  const afterTitle = first + (isUnderlined ? 2 : 1);
  const quote = hasTitle ? findIndexFrom(lines, afterTitle, (line) => !isBlank(line)) : first;

  if (lines[quote]?.startsWith('>')) {
    return findIndexFrom(lines, quote, (line) => !line.startsWith('>'));
  }

  return hasTitle ? afterTitle : null;
}

function toDirective({ fileId, kind, content }: DraftPhoto, known: Set<string>): string {
  const name = dropMarks(content, known)
    .replace(/[[\]{}<>]/g, '')
    .trim();
  const isName = name.length <= MAX_NAME && !/[\n.!?]/.test(name);

  return createProductImageDirective({ fileId, alt: kind === '옵션색상' && isName ? name : '' });
}

export function finishDraft(
  written: string,
  { photos, sources }: Pick<DraftSource, 'photos' | 'sources'>,
): { markdown: string; keywords: string[] } {
  const known = new Set(sources.keys());
  const text = dropPhotos(written.replace(/\r\n?/g, '\n').replace(/<!--[\s\S]*?-->/g, ''));
  const { lines: untagged, keywords } = takeHashtags(toPlainMarks(text, known).replace(CUT_START, ''));
  const { lines, markers } = takeMarkers(untagged);

  if (lines.every(isBlank)) {
    return { markdown: '', keywords };
  }

  const waiting = new Map(photos.map((photo) => [photo.fileId, photo]));
  const places = new Map<number, DraftPhoto[]>();

  const rank = ({ kind }: DraftPhoto) => (kind === '옵션색상' ? 1 : 0);
  const inOrder = (list: Iterable<DraftPhoto>) =>
    [...list].sort((left, right) => rank(left) - rank(right) || left.order - right.order);
  const cited = markers
    .filter(({ line }) => line >= 0)
    .map((marker) => ({ ...marker, before: startOfPhotoFree(lines, marker.line) }));
  const inTurn = [...cited.filter(({ before }) => before === null), ...cited.filter(({ before }) => before !== null)];

  for (const { ids, line, before } of inTurn) {
    const fileIds = new Set(ids.flatMap((id) => sources.get(id) ?? []));
    const chosen = [...waiting.values()].filter(({ fileId }) => fileIds.has(fileId));
    const hasColor = chosen.some((photo) => rank(photo) === 1);
    const taken = [...waiting.values()].filter((photo) => (rank(photo) === 1 ? hasColor : chosen.includes(photo)));

    if (taken.length > 0) {
      const place = before ?? endOfText(lines, line);

      taken.forEach(({ fileId }) => waiting.delete(fileId));
      places.set(place, [...(places.get(place) ?? []), ...taken]);
    }
  }

  const draw = (photo: DraftPhoto) => toDirective(photo, known);
  const opening = endOfOpening(lines);
  const main = inOrder(waiting.values()).find(({ kind }) => kind === '제품컷');
  const directives = new Map([...places].map(([line, chosen]) => [line, inOrder(chosen).map(draw)]));

  if (main && opening !== null) {
    waiting.delete(main.fileId);
    directives.set(opening, [draw(main), ...(directives.get(opening) ?? [])]);
  }

  const rest = inOrder(waiting.values());
  const placed = insertAt(lines, directives).join('\n').trim();
  const others = rest.filter((photo) => rank(photo) === 0).map(draw);
  const colors = rest.filter((photo) => rank(photo) === 1).map(draw);
  const own = new Set(photos.map(draw));
  const markdown = appendDirectives(appendDirectives(placed, others), colors)
    .split('\n')
    .map((line) => (own.delete(line) ? line : dropMarks(line, known)))
    .join('\n');

  return { markdown, keywords };
}
