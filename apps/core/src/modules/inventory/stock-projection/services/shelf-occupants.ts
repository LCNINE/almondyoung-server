import { and, asc, eq, gt, inArray, or, sql } from 'drizzle-orm';
import { DbTx, wmsTables } from '../../schema/inventory.schema';
import { resolveUsualShelves } from '../../core/services/usual-shelf';
import { OccupiedShelfDto, ShelfOccupantDto } from '../dto/location-contents.dto';

const MAX_SHELVES = 100;

export interface ShelfOccupantsQuery {
  warehouseId: string;
  locationIds?: string[];
  search?: string;
}

/** 자릿수와 대시를 다르게 적은 같은 번호가 한 값이 되는 넓은 열쇠. 맞는지는 resolveUsualShelves 가 정한다. */
const looseCode = (code: string) => code.toUpperCase().replace(/[-\s0]/g, '');

const productFields = {
  skuId: wmsTables.skus.id,
  skuName: wmsTables.skus.name,
  productName: wmsTables.skuGroups.name,
};

/** 쓰는 선반마다 정상 재고가 있거나 정해진 선반으로 삼은 상품을 읽는다. */
export async function readShelfOccupants(tx: DbTx, query: ShelfOccupantsQuery): Promise<OccupiedShelfDto[]> {
  const { locations } = wmsTables;
  const search = query.search?.trim().toUpperCase();
  const shelves = await tx
    .select({ locationId: locations.id, locationCode: locations.code })
    .from(locations)
    .where(
      and(
        eq(locations.warehouseId, query.warehouseId),
        eq(locations.isActive, true),
        eq(locations.isSystem, false),
        query.locationIds ? inArray(locations.id, query.locationIds) : undefined,
        search ? sql`strpos(upper(${locations.code}), ${search}) > 0` : undefined,
      ),
    )
    .orderBy(asc(locations.code))
    .limit(query.locationIds?.length ?? MAX_SHELVES);

  if (shelves.length === 0) return [];

  const stock = await readStock(
    tx,
    shelves.map((shelf) => shelf.locationId),
  );
  const candidates = await readUsualCandidates(tx, shelves);
  const facts = new Map([...stock, ...candidates].map((row) => [row.skuId, row]));
  const usual = await resolveUsualShelves(tx, [...facts.keys()], query.warehouseId);

  return shelves.map((shelf) => {
    const stocked = stock.filter((row) => row.locationId === shelf.locationId);
    const stockedIds = new Set(stocked.map((row) => row.skuId));
    const products = [
      ...stocked,
      ...candidates
        .filter((row) => usual.get(row.skuId)?.id === shelf.locationId && !stockedIds.has(row.skuId))
        .map((row) => ({ ...row, quantity: 0 })),
    ].map(
      ({ skuId, skuName, productName, quantity }): ShelfOccupantDto => ({
        skuId,
        skuName,
        productName,
        quantity,
        isUsual: usual.get(skuId)?.id === shelf.locationId,
      }),
    );

    return {
      ...shelf,
      products: products.sort((a, b) => b.quantity - a.quantity || a.skuName.localeCompare(b.skuName, 'ko')),
    };
  });
}

function readStock(tx: DbTx, locationIds: string[]) {
  const { stockLedgers, skus, skuGroups } = wmsTables;

  return tx
    .select({ ...productFields, locationId: stockLedgers.locationId, quantity: stockLedgers.qty })
    .from(stockLedgers)
    .innerJoin(skus, eq(skus.id, stockLedgers.skuId))
    .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
    .where(
      and(
        inArray(stockLedgers.locationId, locationIds),
        eq(stockLedgers.stockState, 'ON_HAND'),
        gt(stockLedgers.qty, 0),
      ),
    );
}

/** 이 선반들이 정해진 선반일 수 있는 상품 — 직접 정했거나, 가져온 상품위치 글자가 비슷한 것. 상품마다 한 줄. */
function readUsualCandidates(tx: DbTx, shelves: { locationId: string; locationCode: string }[]) {
  const { skus, skuGroups, skuShelfPositions } = wmsTables;

  return tx
    .selectDistinct(productFields)
    .from(skus)
    .leftJoin(skuGroups, eq(skuGroups.id, skus.groupId))
    .leftJoin(skuShelfPositions, eq(skuShelfPositions.skuId, skus.id))
    .where(
      and(
        eq(skus.isDeleted, false),
        or(
          inArray(
            skus.primaryLocationId,
            shelves.map((shelf) => shelf.locationId),
          ),
          inArray(
            sql`regexp_replace(upper(${skuShelfPositions.positionCode}), '[-[:space:]0]', '', 'g')`,
            shelves.map((shelf) => looseCode(shelf.locationCode)),
          ),
        ),
      ),
    );
}
