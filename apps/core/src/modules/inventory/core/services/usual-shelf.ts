import { and, eq, inArray, isNull } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { normalizePositionCode } from '../../sku-field-capture/position-code';
import { readShelfNumber } from '../shelf-code-reading';

export interface UsualShelf {
  /** 같은 창고의 사용 중인 일반 로케이션일 때만 채운다. 다른 창고·사용 중지·시스템 자리는 null. */
  usualLocationId: string | null;
  usualLocationCode: string | null;
  /** 평소 선반이 아예 비어 있어 적치가 채울 수 있다. 다른 창고에 정해져 있으면 false. */
  canRememberUsual: boolean;
}

/** 상품의 평소 선반 값과 그 로케이션 행으로 이 창고에서의 평소 선반을 판정한다 — 읽는 곳마다 같은 규칙. */
interface PrimaryLocationFacts {
  primaryLocationId: string | null;
  code: string | null;
  warehouseId: string | null;
  isActive: boolean | null;
  isSystem: boolean | null;
}

function usualShelfOf(row: PrimaryLocationFacts, warehouseId: string): UsualShelf {
  const usable =
    row.primaryLocationId !== null &&
    row.warehouseId?.toLowerCase() === warehouseId.toLowerCase() &&
    row.isActive === true &&
    row.isSystem === false;
  return {
    usualLocationId: usable ? row.primaryLocationId : null,
    usualLocationCode: usable ? row.code : null,
    canRememberUsual: row.primaryLocationId === null,
  };
}

export async function readUsualShelves(
  tx: DbTx,
  skuIds: readonly string[],
  warehouseId: string,
): Promise<Map<string, UsualShelf>> {
  const ids = [...new Set(skuIds)];
  if (ids.length === 0) return new Map();
  const rows = await tx
    .select({
      skuId: wmsTables.skus.id,
      primaryLocationId: wmsTables.skus.primaryLocationId,
      code: wmsTables.locations.code,
      warehouseId: wmsTables.locations.warehouseId,
      isActive: wmsTables.locations.isActive,
      isSystem: wmsTables.locations.isSystem,
    })
    .from(wmsTables.skus)
    .leftJoin(wmsTables.locations, eq(wmsTables.locations.id, wmsTables.skus.primaryLocationId))
    .where(inArray(wmsTables.skus.id, ids));
  return new Map(rows.map((row) => [row.skuId, usualShelfOf(row, warehouseId)]));
}

/**
 * 평소 선반이 비어 있는 상품만 이 자리로 정한다 — 이미 정해진 값은 다른 창고 것이라도 덮지 않는다.
 * 같은 창고의 사용 중인 일반 로케이션이 아니면 아무것도 하지 않는다. 정했으면 true.
 */
export async function rememberUsualShelf(
  tx: DbTx,
  skuId: string,
  locationId: string,
  warehouseId: string,
): Promise<boolean> {
  const [location] = await tx
    .select({ id: wmsTables.locations.id })
    .from(wmsTables.locations)
    .where(
      and(
        eq(wmsTables.locations.id, locationId),
        eq(wmsTables.locations.warehouseId, warehouseId),
        eq(wmsTables.locations.isActive, true),
        eq(wmsTables.locations.isSystem, false),
      ),
    )
    .limit(1);
  if (!location) return false;
  const updated = await tx
    .update(wmsTables.skus)
    .set({ primaryLocationId: locationId })
    .where(and(eq(wmsTables.skus.id, skuId), isNull(wmsTables.skus.primaryLocationId)))
    .returning({ id: wmsTables.skus.id });
  return updated.length > 0;
}

/** 입고 창과 적치 화면이 함께 쓰는 정해진 선반 판정. */
export interface ResolvedShelf {
  /** 이 창고의 등록된 쓰는 선반일 때만 채운다. */
  id: string | null;
  /** id 가 있으면 그 선반의 등록된 코드, 없으면 가져온 상품위치 글자 그대로. */
  code: string | null;
  /** 다른 선반을 고르면 서버가 그 선반을 기억한다. */
  canRemember: boolean;
}

export interface UsualShelfFields {
  usualShelfId: string | null;
  usualShelfCode: string | null;
  canRememberUsual: boolean;
}

export function usualShelfFields(shelf: ResolvedShelf | undefined): UsualShelfFields {
  return {
    usualShelfId: shelf?.id ?? null,
    usualShelfCode: shelf?.code ?? null,
    canRememberUsual: shelf?.canRemember ?? false,
  };
}

/** 이 창고에서의 정해진 선반 — 쓰는 평소 선반, 없으면 가져온 상품위치. 재고 기록이 없는 상품도 읽는다. */
export async function resolveUsualShelves(
  tx: DbTx,
  skuIds: readonly string[],
  warehouseId: string,
): Promise<Map<string, ResolvedShelf>> {
  const primary = await readUsualShelves(tx, skuIds, warehouseId);
  const withoutPrimary = [...primary].filter(([, shelf]) => shelf.usualLocationId === null).map(([skuId]) => skuId);
  const imported = await readImportedShelves(tx, withoutPrimary, warehouseId);
  const resolved = new Map<string, ResolvedShelf>();

  for (const [skuId, shelf] of primary) {
    const written = imported.get(skuId);

    if (shelf.usualLocationId !== null) {
      resolved.set(skuId, { id: shelf.usualLocationId, code: shelf.usualLocationCode, canRemember: false });
      continue;
    }

    resolved.set(skuId, {
      id: written?.id ?? null,
      code: written?.code ?? null,
      canRemember: shelf.canRememberUsual && !written?.id,
    });
  }

  return resolved;
}

/**
 * 입고·적치하며 넣은 선반을 기억한다. 가져온 상품위치가 이 창고의 쓰는 선반이면 그것이 이미 정해진 선반이므로,
 * 다른 선반에 넣었을 때는 기억하지 않는다. 기억한 상품 id 를 돌려준다.
 */
export async function rememberInboundShelves(
  tx: DbTx,
  lines: readonly { skuId: string; locationId: string }[],
  warehouseId: string,
): Promise<Set<string>> {
  const usual = await resolveUsualShelves(
    tx,
    lines.map((line) => line.skuId),
    warehouseId,
  );
  const remembered = new Set<string>();
  // 여러 창고의 입고가 같은 상품들을 반대 순서로 잠그지 않게 상품 순서로 적는다.
  const ordered = [...lines].sort((a, b) => a.skuId.localeCompare(b.skuId));

  for (const { skuId, locationId } of ordered) {
    const shelf = usual.get(skuId.toLowerCase());
    const allowed = shelf?.canRemember === true || shelf?.id === locationId.toLowerCase();

    if (allowed && (await rememberUsualShelf(tx, skuId, locationId, warehouseId))) {
      remembered.add(skuId);
    }
  }

  return remembered;
}

export async function rememberInboundShelf(
  tx: DbTx,
  skuId: string,
  locationId: string,
  warehouseId: string,
): Promise<boolean> {
  const remembered = await rememberInboundShelves(tx, [{ skuId, locationId }], warehouseId);

  return remembered.size > 0;
}

/** 가져온 상품위치 글자를 적힌 그대로, 또는 자릿수만 채운 꼴로 이 창고의 쓰는 선반에 맞춘다. */
async function readImportedShelves(
  tx: DbTx,
  skuIds: readonly string[],
  warehouseId: string,
): Promise<Map<string, { id: string | null; code: string }>> {
  if (skuIds.length === 0) return new Map();

  const { skuShelfPositions, locations } = wmsTables;
  const positions = await tx
    .select({ skuId: skuShelfPositions.skuId, positionCode: skuShelfPositions.positionCode })
    .from(skuShelfPositions)
    .where(inArray(skuShelfPositions.skuId, [...skuIds]));

  if (positions.length === 0) return new Map();

  const candidates = positions.map(({ skuId, positionCode }) => {
    const written = normalizePositionCode(positionCode);

    return { skuId, positionCode, written, padded: readShelfNumber(written)?.code ?? written };
  });
  const codes = [...new Set(candidates.flatMap(({ written, padded }) => [written, padded]))];
  const shelves = await tx
    .select({ id: locations.id, code: locations.code })
    .from(locations)
    .where(
      and(
        eq(locations.warehouseId, warehouseId),
        inArray(locations.code, codes),
        eq(locations.isActive, true),
        eq(locations.isSystem, false),
      ),
    );
  const byCode = new Map(shelves.map((shelf) => [shelf.code, shelf]));

  return new Map(
    candidates.map(({ skuId, positionCode, written, padded }) => [
      skuId,
      byCode.get(written) ?? byCode.get(padded) ?? { id: null, code: positionCode },
    ]),
  );
}
