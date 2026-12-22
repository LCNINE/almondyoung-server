import { and, eq, inArray, isNull, sql, type SQLWrapper } from 'drizzle-orm';
import { alias } from 'drizzle-orm/pg-core';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { normalizePositionCode } from '../../sku-field-capture/position-code';
import { readShelfNumber } from '../shelf-code-reading';

/** 화면에 보일 정해진 선반 — `skus` 에 `usualShelf`(조건 `usualShelfOn`)와 `skuShelfPositions` 를 left join 해서 쓴다. */
export const usualShelf = alias(wmsTables.locations, 'usual_shelf');

export function usualShelfOn(warehouseId: string | SQLWrapper) {
  return and(
    eq(usualShelf.id, wmsTables.skus.primaryLocationId),
    eq(usualShelf.warehouseId, warehouseId),
    eq(usualShelf.isActive, true),
    eq(usualShelf.isSystem, false),
  );
}

export const usualShelfCodeSql = sql<
  string | null
>`coalesce(${usualShelf.code}, ${wmsTables.skuShelfPositions.positionCode})`;

export interface UsualShelf {
  /** 같은 창고의 사용 중인 일반 로케이션일 때만 채운다. 다른 창고·사용 중지·시스템 자리는 null. */
  usualLocationId: string | null;
  usualLocationCode: string | null;
  /** 평소 선반이 아예 비어 있어 적치가 채울 수 있다. 다른 창고에 정해져 있으면 false. */
  canRememberUsual: boolean;
}

/** 상품의 평소 선반 값과 그 로케이션 행으로 이 창고에서의 평소 선반을 판정한다 — 읽는 곳마다 같은 규칙. */
export interface PrimaryLocationFacts {
  primaryLocationId: string | null;
  code: string | null;
  warehouseId: string | null;
  isActive: boolean | null;
  isSystem: boolean | null;
}

export function usualShelfOf(row: PrimaryLocationFacts, warehouseId: string): UsualShelf {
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

/** 이 창고에서 보일 정해진 선반 코드 — 사용 중인 평소 선반, 없으면 가져온 상품위치. 재고 기록이 없어도 읽는다. */
export async function readUsualShelfCode(tx: DbTx, skuId: string, warehouseId: string): Promise<string | null> {
  const { skus, skuShelfPositions } = wmsTables;
  const [row] = await tx
    .select({ code: usualShelfCodeSql })
    .from(skus)
    .leftJoin(usualShelf, usualShelfOn(warehouseId))
    .leftJoin(skuShelfPositions, eq(skuShelfPositions.skuId, skus.id))
    .where(eq(skus.id, skuId));

  return row?.code ?? null;
}

/**
 * 입고하며 넣은 선반을 기억한다. 가져온 상품위치가 이 창고의 쓰는 선반이면 그것이 이미 정해진 선반이므로,
 * 다른 선반에 넣었을 때는 기억하지 않는다.
 */
export async function rememberInboundShelf(
  tx: DbTx,
  skuId: string,
  locationId: string,
  warehouseId: string,
): Promise<boolean> {
  const importedId = await findImportedShelfId(tx, skuId, warehouseId);

  if (importedId !== null && importedId !== locationId.toLowerCase()) {
    return false;
  }

  return rememberUsualShelf(tx, skuId, locationId, warehouseId);
}

async function findImportedShelfId(tx: DbTx, skuId: string, warehouseId: string): Promise<string | null> {
  const { skuShelfPositions, locations } = wmsTables;
  const [position] = await tx
    .select({ positionCode: skuShelfPositions.positionCode })
    .from(skuShelfPositions)
    .where(eq(skuShelfPositions.skuId, skuId));

  if (!position) {
    return null;
  }

  const written = normalizePositionCode(position.positionCode);
  const codes = [written, readShelfNumber(written)?.code ?? written];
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
  const shelf = shelves.find((row) => row.code === written) ?? shelves[0];

  return shelf?.id ?? null;
}
