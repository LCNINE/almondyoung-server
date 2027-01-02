export type DiffLine = { kind: 'same' | 'add' | 'del'; text: string };

export function diffLines(prev: string | null, next: string): DiffLine[] {
  const b = next.split('\n');

  if (prev === null) {
    return b.map((text) => ({ kind: 'same', text }));
  }

  const a = prev.split('\n');
  // lcs[i][j] = a[i..], b[j..] 의 최장 공통 줄 수
  const lcs = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));

  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      lcs[i][j] = a[i] === b[j] ? lcs[i + 1][j + 1] + 1 : Math.max(lcs[i + 1][j], lcs[i][j + 1]);
    }
  }

  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;

  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      out.push({ kind: 'same', text: a[i] });
      i++;
      j++;
    } else if (lcs[i + 1][j] >= lcs[i][j + 1]) {
      out.push({ kind: 'del', text: a[i] });
      i++;
    } else {
      out.push({ kind: 'add', text: b[j] });
      j++;
    }
  }

  while (i < a.length) {
    out.push({ kind: 'del', text: a[i++] });
  }

  while (j < b.length) {
    out.push({ kind: 'add', text: b[j++] });
  }

  return out;
}
