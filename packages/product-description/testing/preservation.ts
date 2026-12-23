import type { DescriptionNode } from '../description-layout';
import { PRODUCT_IMAGE_DIRECTIVE_NAME } from '../directive';
import { parseHashtagParagraph } from '../hashtag-paragraph';

const KEPT_TAGS = ['h1', 'h2', 'h3', 'h4', 'strong', 'em', 'del', 'a', 'code', 'li', 'blockquote', 'td', 'th'];

export function toHtml(node: DescriptionNode): string {
  const children = () => (node.children ?? []).map(toHtml).join('');
  const wrap = (tag: string) => `<${tag}>${children()}</${tag}>`;

  switch (node.type) {
    case 'text':
      return escapeHtml(node.value ?? '');
    case 'html':
      return escapeHtml(node.value ?? '');
    case 'inlineCode':
    case 'code':
      return `<code>${escapeHtml(node.value ?? '')}</code>`;
    case 'strong':
      return wrap('strong');
    case 'emphasis':
      return wrap('em');
    case 'delete':
      return wrap('del');
    case 'link':
      return `<a href="${node.url}">${children()}</a>`;
    case 'image':
      return `<img src="${node.url}"/>`;
    case 'leafDirective':
      return `<img src="${node.attributes?.fileId}"/>`;
    case 'textDirective':
      return node.name === PRODUCT_IMAGE_DIRECTIVE_NAME ? `<img src="${node.attributes?.fileId}"/>` : children();
    case 'heading':
      return wrap(`h${node.depth}`);
    case 'listItem':
      return wrap('li');
    case 'list':
      return wrap(node.ordered ? 'ol' : 'ul');
    case 'blockquote':
      return wrap('blockquote');
    case 'table':
      return `<table><tbody>${children()}</tbody></table>`;
    case 'tableRow':
      return wrap('tr');
    case 'tableCell':
      return wrap('td');
    case 'paragraph':
      return wrap('p');
    default:
      return children();
  }
}

const FOLD_START = '<fold>';
const FOLD_END = '</fold>';
const LAST_PARAGRAPH = /<p>([^<]*)<\/p>\s*(?:<\/div>)*$/;
const LAST_BADGES = /<div class="not-prose[^>]*>((?:<span>[^<]*<\/span>)+)<\/div>\s*(?:<\/div>)*$/;

export function comparePreservation(original: string, layout: string): { expected: string[]; actual: string[] } {
  const actual = readTokens(layout);
  const folds = foldsOf(actual);
  const { body, hashtags } = splitHashtags(original);
  const tags = readTokens(hashtags);
  const moved = tags.length > 0 && actual.slice(actual.lastIndexOf(FOLD_END) + 1).join('\n') === tags.join('\n');
  const sections = toSections(readTokens(moved ? body : original));
  const kept: string[] = [];
  const folded: string[] = [];

  sections.forEach((section, index) => {
    const holdsTags = !moved && tags.length > 0 && index === sections.length - 1;

    if (!holdsTags && folds[0]?.join('\n') === section.join('\n')) {
      folds.shift();
      folded.push(FOLD_START, ...section, FOLD_END);
    } else {
      kept.push(...section);
    }
  });

  return { expected: [...kept, ...folded, ...(moved ? tags : [])], actual };
}

function readTokens(html: string): string[] {
  const tokens: string[] = [];
  const visible = html.replace(/<figcaption[^>]*>.*?<\/figcaption>/g, '').replace(/<link[^>]*>/g, '');
  let depth = 0;

  for (const [chunk, closing, tag, attributes] of Array.from(visible.matchAll(/<(\/?)(\w+)([^>]*)>|[^<]+/g))) {
    if (!tag) {
      tokens.push(...chunk.split(/[ \t\r\n]+/).filter(Boolean));
    } else if (tag === 'details') {
      if (depth === (closing ? 1 : 0)) {
        tokens.push(closing ? FOLD_END : FOLD_START);
      }

      depth += closing ? -1 : 1;
    } else if (tag === 'img') {
      tokens.push(`img ${/src="([^"]*)"/.exec(attributes)?.[1]}`);
    } else if (KEPT_TAGS.includes(tag)) {
      tokens.push(`<${closing}${tag}${/ href="[^"]*"/.exec(attributes)?.[0] ?? ''}>`);
    }
  }

  return tokens;
}

function foldsOf(tokens: string[]): string[][] {
  return tokens.flatMap((token, index) =>
    token === FOLD_START ? [tokens.slice(index + 1, tokens.indexOf(FOLD_END, index))] : [],
  );
}

function splitHashtags(html: string): { body: string; hashtags: string } {
  const last = LAST_BADGES.exec(html) ?? LAST_PARAGRAPH.exec(html);

  if (!last || !parseHashtagParagraph(decodeHtml(last[1].replace(/<[^>]+>/g, ' ')))) {
    return { body: html, hashtags: '' };
  }

  return { body: html.slice(0, last.index), hashtags: last[0] };
}

function toSections(tokens: string[]): string[][] {
  const sections: string[][] = [[]];

  for (const token of tokens) {
    if (['<h1>', '<h2>'].includes(token)) {
      sections.push([]);
    }

    sections[sections.length - 1].push(token);
  }

  return sections;
}

function decodeHtml(value: string): string {
  return value
    .replace(/&#x([0-9a-f]+);/gi, (_, code: string) => String.fromCodePoint(parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code: string) => String.fromCodePoint(Number(code)))
    .replace(/&quot;/g, '"')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
