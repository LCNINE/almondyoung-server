const MIN_TAGS = 3;

export function parseHashtagParagraph(text: string, minTags = MIN_TAGS): string[] | null {
  const tokens = text.trim().split(/\s+/);

  if (tokens.length < minTags || !tokens.every((token) => /^#[^\s#]+$/.test(token))) {
    return null;
  }

  return tokens;
}
