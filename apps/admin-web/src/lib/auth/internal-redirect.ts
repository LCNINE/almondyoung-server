const BASE = 'http://internal.invalid';

// 문자열 검사로는 `/\evil.com`·`/\t/evil.com` 이 빠져나간다 — 브라우저와 같은 규칙으로 해석해 본다.
export function sanitizeInternalRedirect(value: string | null): string {
  if (!value?.startsWith('/')) return '/';

  const url = new URL(value, BASE);
  if (url.origin !== BASE) return '/';

  return url.pathname + url.search + url.hash;
}
