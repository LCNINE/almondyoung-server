import { createProductImageDirective } from './directive';
import type { DraftPhoto, DraftSource } from './draft-source';
import { parseHashtagParagraph } from './hashtag-paragraph';

const HASHTAG_LINE = /^#[^\s#]\S*(\s+#[^\s#]\S*)*\s*$/;
const FOLDED_HEADING = /자주 묻는 질문|주의사항|FAQ/i;
const MARKER = /[ \t]*(?:\\?\[){2,}([^[\]\n]*)\](?:\\?\])+/g;
const OPENED_MARKER = /(?:\\?\[){2,}/g;
const MARKER_TOKEN = /^(?:\\?[[\]]|[A-Za-z]{1,2}\d+(?![A-Za-z\d])|[A-Za-z]$|[ \t]*\n?[ \t]*,|[ \t]+|\n(?![ \t]*\n))/;
const SINGLE_MARKER = /\\?\[([FUC]\d+(?:[ \t]*,[ \t]*[FUC]\d+)*)(?:\\?\])+/g;
const PHOTO_CONTAINER = /^[ \t]*:{3,}product-image[^\n]*\n([\s\S]*?)^[ \t]*:{3,}[ \t]*$/gm;
const PHOTO_NAME = String.raw`[ \t]*\\?:{1,}product-image(?:\[[^\]\n]*\])?`;
const ATTRIBUTE = String.raw`[\w:.#-]+(?:\s*=\s*(?:"[^"\n]*"|'[^'\n]*'|[^\s"'}]+))?`;
const PHOTO_DIRECTIVE = new RegExp(
  `${PHOTO_NAME}(?:${[
    String.raw`\{\s*(?:${ATTRIBUTE}(?:\s+|(?=\})))*\}`,
    String.raw`\{(?:"[^"\n]*"|'[^'\n]*'|[^}"'\n])*\}`,
    String.raw`\{\s*(?:fileId|alt)=[^\n]*`,
  ].join('|')})?`,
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

function isFoldedHeading(lines: string[], at: number): boolean {
  const heading = readHeading(lines, at);

  return heading !== null && heading.level > 1 && FOLDED_HEADING.test(heading.text.replace(/[*_~`\\]/g, ''));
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
  const folded = lines.findIndex((_, index) => isFoldedHeading(lines, index));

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

function dropPhotos(text: string): string {
  return text.replace(PHOTO_CONTAINER, '$1').replace(PHOTO_DIRECTIVE, '');
}

function readOpenedMarker(text: string, start: number): { ids: string[]; end: number } {
  const ids: string[] = [];
  let depth = 0;
  let end = start;
  let at = start;

  while (at < text.length) {
    const [token] = MARKER_TOKEN.exec(text.slice(at)) ?? [''];

    if (token === '') {
      break;
    }

    at += token.length;

    if (token.endsWith('[')) {
      depth += 1;
    } else if (token.endsWith(']')) {
      depth -= 1;
      end = at;
    } else if (/[A-Za-z,]/.test(token)) {
      end = at;
    }

    if (/\d/.test(token)) {
      ids.push(token);
    }

    if (depth === 0) {
      const [closing] = /^(?:\\?\])*/.exec(text.slice(at)) ?? [''];

      return { ids, end: at + closing.length };
    }
  }

  const [opening] = /^(?:\\?\[)+/.exec(text.slice(start)) ?? [''];

  return { ids, end: Math.max(end, start + opening.length) };
}

function closeMarkers(text: string): string {
  let closed = '';
  let at = 0;

  for (const { index } of text.matchAll(OPENED_MARKER)) {
    if (index === undefined || index < at) {
      continue;
    }

    const [whole] = /^(?:\\?\[){2,}[^[\]\n]*\](?:\\?\])+/.exec(text.slice(index)) ?? [];
    const { ids, end } = readOpenedMarker(text, index);

    closed += text.slice(at, index) + (whole ?? `[[${ids.join(',')}]]`);
    at = whole ? index + whole.length : end;
  }

  return closed + text.slice(at);
}

function closeSingleMarkers(text: string, known: Set<string>): string {
  let closed = text;

  for (const match of [...text.matchAll(SINGLE_MARKER)].reverse()) {
    const start = match.index ?? 0;
    const before = closed.slice(0, start);
    const after = closed.slice(start + match[0].length);
    const isAtEnd = /^[*_]*[ \t]*(?:[.!?。|]|\[\[|\n|$)/.test(after) || /[.!?。][*_]*[ \t]*$/.test(before);
    const isKnown = match[1].split(',').some((id) => known.has(id.trim()));

    if (isKnown && isAtEnd && !/^[([:]/.test(after.replace(/^\[\[/, ''))) {
      closed = `${before}[[${match[1]}]]${after}`;
    }
  }

  return closed;
}

function toPlainMarkers(markdown: string, known: Set<string>): string {
  return closeSingleMarkers(closeMarkers(markdown), known).replace(/\\?\[\s*$/, '');
}

function dropMarks(text: string, known: Set<string>): string {
  return dropPhotos(toPlainMarkers(text, known).replace(MARKER, ''));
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
    const unmarked = line.replace(MARKER, (_, names: string) => {
      ids.push(...[...names.matchAll(/[A-Za-z]+\d+/g)].map(([id]) => id.toUpperCase()));

      return '';
    });
    const text = dropPhotos(unmarked);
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

function isInFoldedSection(lines: string[], at: number): boolean {
  let level = Infinity;

  for (let index = at; index >= 0; index -= 1) {
    const current = readHeading(lines, index)?.level ?? 0;

    if (current > 1 && current < level) {
      level = current;

      if (isFoldedHeading(lines, index)) {
        return true;
      }
    }
  }

  return false;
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
  const { lines: untagged, keywords } = takeHashtags(toPlainMarkers(text, known));
  const { lines, markers } = takeMarkers(untagged);

  if (lines.every(isBlank)) {
    return { markdown: '', keywords };
  }

  const waiting = new Map(photos.map((photo) => [photo.fileId, photo]));
  const places = new Map<number, DraftPhoto[]>();

  const rank = ({ kind }: DraftPhoto) => (kind === '옵션색상' ? 1 : 0);
  const inOrder = (list: Iterable<DraftPhoto>) =>
    [...list].sort((left, right) => rank(left) - rank(right) || left.order - right.order);
  const citedBy = ({ ids }: Marker) => new Set(ids.flatMap((id) => sources.get(id) ?? []));
  const cited = markers.filter(({ line }) => line >= 0);
  const isFolded = ({ line }: Marker) => isInFoldedSection(lines, line);

  for (const marker of cited.filter((candidate) => !isFolded(candidate))) {
    const fileIds = citedBy(marker);
    const chosen = [...waiting.values()].filter(({ fileId }) => fileIds.has(fileId));
    const hasColor = chosen.some((photo) => rank(photo) === 1);
    const taken = [...waiting.values()].filter((photo) => (rank(photo) === 1 ? hasColor : chosen.includes(photo)));

    if (taken.length > 0) {
      const line = endOfText(lines, marker.line);

      taken.forEach(({ fileId }) => waiting.delete(fileId));
      places.set(line, [...(places.get(line) ?? []), ...taken]);
    }
  }

  const foldedOnly = new Set(cited.filter(isFolded).flatMap((marker) => [...citedBy(marker)]));
  const opening = endOfOpening(lines);
  const main = inOrder(waiting.values()).find(({ fileId, kind }) => kind === '제품컷' && !foldedOnly.has(fileId));
  const draw = (photo: DraftPhoto) => toDirective(photo, known);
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
