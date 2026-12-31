import type { NaverStockTarget } from '../../../apps/channel-adapter/src/services/market-stock/naver-stock.target';
import type { NaverOriginProduct } from '../../../apps/channel-adapter/src/zods/naver/naver.product.zod';

/** 쓰기 전후의 네이버 상품을 비교한다. 네이버를 부르지 않는다. */
export type Change = { path: string; before: unknown; after: unknown };

export type SendTarget = Exclude<NaverStockTarget, { kind: 'unsupported' }>;

/** 달라진 칸의 경로와 앞뒤 값. 한쪽에만 있는 칸은 없는 쪽이 `undefined` 다. */
export function changedPaths(before: unknown, after: unknown): Change[] {
  return walk('', before, after);
}

/** 재고를 보냈을 때 바뀌어도 되는 것은 판매 상태, 상품의 재고, 보낸 옵션의 재고뿐이다. `before` 는 보내기 전 상품이다. */
export function unexpectedChanges(
  changes: readonly Change[],
  before: NaverOriginProduct,
  target: SendTarget,
): Change[] {
  const allowed = new Set(['statusType', 'stockQuantity']);
  if (target.kind !== 'product') {
    const list = target.kind === 'combination' ? 'optionCombinations' : 'optionStandards';
    const index = before.detailAttribute.optionInfo?.[list]?.findIndex((option) => option.id === target.id) ?? -1;
    // 옵션 순서가 바뀌었으면 그 자리의 `id` 도 바뀐 칸으로 걸린다.
    if (index >= 0) allowed.add(`detailAttribute.optionInfo.${list}[${index}].stockQuantity`);
  }
  return changes.filter(({ path }) => !allowed.has(path));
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
