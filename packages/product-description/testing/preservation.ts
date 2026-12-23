import type { DescriptionNode } from '../description-layout';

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

type Rendered = { rest: string[]; folded: string[][] };

export function comparePreservation(original: string, layout: string): { expected: Rendered; actual: Rendered } {
  const actual = readTokens(layout);
  const expected: Rendered = { rest: [], folded: [] };

  for (const section of toSections(readTokens(original).rest)) {
    const next = actual.folded[expected.folded.length];

    if (next && next.join('\n') === section.join('\n')) {
      expected.folded.push(section);
    } else {
      expected.rest.push(...section);
    }
  }

  return { expected, actual };
}

function readTokens(html: string): Rendered {
  const result: Rendered = { rest: [], folded: [] };
  const visible = html.replace(/<figcaption[^>]*>.*?<\/figcaption>/g, '').replace(/<link[^>]*>/g, '');
  let depth = 0;

  for (const [chunk, closing, tag, attributes] of Array.from(visible.matchAll(/<(\/?)(\w+)([^>]*)>|[^<]+/g))) {
    if (tag === 'details') {
      depth += closing ? -1 : 1;

      if (!closing && depth === 1) {
        result.folded.push([]);
      }

      continue;
    }

    const target = depth > 0 ? result.folded[result.folded.length - 1] : result.rest;

    if (!tag) {
      target.push(...chunk.split(/\s+/).filter(Boolean));
    } else if (tag === 'img') {
      target.push(`img ${/src="([^"]*)"/.exec(attributes)?.[1]}`);
    } else if (KEPT_TAGS.includes(tag)) {
      target.push(`<${closing}${tag}${/ href="[^"]*"/.exec(attributes)?.[0] ?? ''}>`);
    }
  }

  return result;
}

function toSections(tokens: string[]): string[][] {
  const sections: string[][] = [[]];

  for (const token of tokens) {
    if (['<h1>', '<h2>'].includes(token) || /^#[^\s#]/.test(token)) {
      sections.push([]);
    }

    sections[sections.length - 1].push(token);
  }

  return sections;
}

function escapeHtml(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}
