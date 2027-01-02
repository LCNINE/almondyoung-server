/** 로그 한 줄에 싣는 항목 수. */
const LOGGED_ENTRIES = 10;

/** «개수 (앞의 몇 개)» — 많아도 로그 한 줄이 길어지지 않는다. */
export function sampleOf(entries: readonly string[]): string {
  if (entries.length === 0) return '0';
  const rest = entries.length > LOGGED_ENTRIES ? ', …' : '';
  return `${entries.length} (${entries.slice(0, LOGGED_ENTRIES).join(', ')}${rest})`;
}
