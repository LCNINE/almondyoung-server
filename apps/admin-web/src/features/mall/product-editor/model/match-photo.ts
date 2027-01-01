export type PhotoItem = { id: string; file: File; valueId: string | null };

export type NamedValue = { id: string; name: string };

const DIGIT = /\d/;
const LATIN = /[a-z]/;

function toWords(text: string): string {
  return text
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}.]+/gu, ' ')
    .replace(/(?<!\d)\.|\.(?!\d)/g, ' ')
    .replace(/ +/g, ' ')
    .trim();
}

function gapBetween(left: string, right: string, hasSpace: boolean): string {
  if (DIGIT.test(left) && DIGIT.test(right)) {
    return hasSpace ? ' ' : '';
  }

  return ' ?';
}

function edgeOf(character: string, isShort: boolean): string | null {
  if (DIGIT.test(character)) {
    return '[\\d.]';
  }

  if (LATIN.test(character)) {
    return '[a-z0-9]';
  }

  return isShort ? '[^ ]' : null;
}

function toPattern(text: string): string | null {
  const words = toWords(text);
  const characters = [...words.replace(/ /g, '')];

  if (characters.length === 0) {
    return null;
  }

  let body = '';
  let previous = '';
  let hasSpace = false;

  for (const character of words) {
    if (character === ' ') {
      hasSpace = true;
      continue;
    }

    const gap = previous && gapBetween(previous, character, hasSpace);
    body += gap + (character === '.' ? '\\.' : character);
    previous = character;
    hasSpace = false;
  }

  const isShort = characters.length === 1;
  const before = edgeOf(characters[0], isShort);
  const after = edgeOf(previous, isShort);

  return `${before ? `(?<!${before})` : ''}${body}${after ? `(?!${after})` : ''}`;
}

function toNumber(digits: string): string {
  return digits.replace(/^0+(?=\d)/, '');
}

type Matcher = { id: string; patterns: RegExp[]; number: string | null };

type Span = { matcher: Matcher; start: number; end: number };

function toMatcher({ id, name }: NamedValue): Matcher[] {
  const words = toWords(name);
  const full = toPattern(name);

  if (!full) {
    return [];
  }

  const text = toPattern(words.replace(/^\d+ /, ''));
  const sources = /^[\d. ]+$/.test(words) ? [`^${full}$`] : [full, text];
  const leading = /^(\d+)(?!\d|\.\d)/.exec(words);

  return [
    {
      id,
      patterns: sources.flatMap((source) =>
        source ? [new RegExp(source, 'g')] : []
      ),
      number: leading ? toNumber(leading[1]) : null,
    },
  ];
}

function readNumber(words: string): string | null {
  const found = /^(\d+)(?: |$)/.exec(words);

  return found ? toNumber(found[1]) : null;
}

function findAll(pattern: RegExp, words: string): RegExpExecArray[] {
  const all: RegExpExecArray[] = [];
  pattern.lastIndex = 0;

  for (let found = pattern.exec(words); found; found = pattern.exec(words)) {
    all.push(found);
    pattern.lastIndex = found.index + 1;
  }

  return all;
}

function findSpans(matchers: Matcher[], words: string): Span[] {
  return matchers.flatMap((matcher) =>
    matcher.patterns.flatMap((pattern) =>
      findAll(pattern, words).map(({ index, 0: found }) => ({
        matcher,
        start: index,
        end: index + found.length,
      }))
    )
  );
}

function isInside(inner: Span, outer: Span): boolean {
  return (
    outer.start <= inner.start &&
    inner.end <= outer.end &&
    outer.end - outer.start > inner.end - inner.start
  );
}

function findNamed(spans: Span[]): Matcher[] {
  const outermost = spans.filter(
    (span) => !spans.some((other) => isInside(span, other))
  );

  return [...new Set(outermost.map(({ matcher }) => matcher))];
}

function onlyId(matchers: Matcher[]): string | null {
  return matchers.length === 1 ? matchers[0].id : null;
}

export function createPhotoMatcher(
  values: NamedValue[],
  productName: string
): (fileName: string) => string | null {
  const matchers = values.flatMap(toMatcher);
  const product = toPattern(productName);
  const productPattern = product ? new RegExp(product) : null;

  return (fileName) => {
    const words = toWords(fileName.replace(/\.[a-z][a-z0-9]*$/i, ''));
    const spans = findSpans(matchers, words);
    const isWholeName = spans.some(
      ({ start, end }) => start === 0 && end === words.length
    );
    const rest =
      productPattern && !isWholeName
        ? toWords(words.replace(productPattern, ' '))
        : words;
    const number = readNumber(rest);
    const named = /^\d+$/.test(rest)
      ? []
      : findNamed(rest === words ? spans : findSpans(matchers, rest));
    const numbered =
      number === null
        ? []
        : matchers.filter((matcher) => matcher.number === number);

    if (named.length === 0) {
      return onlyId(numbered);
    }

    if (numbered.length === 0) {
      return onlyId(named);
    }

    return onlyId(named.filter((matcher) => numbered.includes(matcher)));
  };
}

export function matchPhoto(
  fileName: string,
  values: NamedValue[],
  productName: string
): string | null {
  return createPhotoMatcher(values, productName)(fileName);
}

export function placePhotos<Item extends PhotoItem>(
  items: Item[],
  values: NamedValue[],
  productName: string
): Item[] {
  const match = createPhotoMatcher(values, productName);
  const used = new Set<string>();

  return items.map((item) => {
    const valueId = match(item.file.name);

    if (!valueId || used.has(valueId)) {
      return { ...item, valueId: null };
    }

    used.add(valueId);

    return { ...item, valueId };
  });
}

export function movePhoto<Item extends PhotoItem>(
  items: Item[],
  photoId: string,
  valueId: string | null
): Item[] {
  const moved = items.find((item) => item.id === photoId);

  if (!moved || moved.valueId === valueId) {
    return items;
  }

  return items.map((item) => {
    if (item.id === photoId) {
      return { ...item, valueId };
    }

    return valueId !== null && item.valueId === valueId
      ? { ...item, valueId: moved.valueId }
      : item;
  });
}

export function fillInOrder<Item extends PhotoItem>(
  items: Item[],
  emptyValueIds: string[]
): Item[] {
  const used = new Set(items.map((item) => item.valueId));
  const waiting = emptyValueIds.filter((id) => !used.has(id));

  return items.map((item) =>
    item.valueId === null ? { ...item, valueId: waiting.shift() ?? null } : item
  );
}
