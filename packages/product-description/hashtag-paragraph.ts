const MIN_TAGS = 3;

export function parseHashtagParagraph(text: string): string[] | null {
  const tokens = text.trim().split(/\s+/);

  if (tokens.length < MIN_TAGS || !tokens.every((token) => /^#[^\s#]+$/.test(token))) {
    return null;
  }

  return tokens;
}
