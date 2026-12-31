/** 쓰기 전후의 네이버 상품을 비교한다. 네이버를 부르지 않는다. */
export type Change = { path: string; before: unknown; after: unknown };

/** 달라진 칸의 경로와 앞뒤 값. 한쪽에만 있는 칸은 없는 쪽이 `undefined` 다. */
export function changedPaths(before: unknown, after: unknown): Change[] {
  return walk('', before, after);
}

/** 재고를 보냈을 때 바뀌어도 되는 것은 `stockQuantity` 칸들과 상품의 판매 상태뿐이다. */
export function unexpectedChanges(changes: readonly Change[]): Change[] {
  return changes.filter(({ path }) => path !== 'statusType' && !/(^|\.)stockQuantity$/.test(path));
}

function walk(path: string, before: unknown, after: unknown): Change[] {
  if (Object.is(before, after)) return [];
  const bothNested = isObject(before) && isObject(after) && Array.isArray(before) === Array.isArray(after);
  if (!bothNested) return [{ path, before, after }];

  const inArray = Array.isArray(before);
  const left = new Map(Object.entries(before));
  const right = new Map(Object.entries(after));
  return [...new Set([...left.keys(), ...right.keys()])].flatMap((key) => {
    const child = inArray ? `${path}[${key}]` : path ? `${path}.${key}` : key;
    return walk(child, left.get(key), right.get(key));
  });
}

function isObject(value: unknown): value is object {
  return typeof value === 'object' && value !== null;
}
