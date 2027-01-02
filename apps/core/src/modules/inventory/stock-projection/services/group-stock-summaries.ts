import { StockSummaryGroupDto, StockSummaryGroupSkuDto } from '../dto/stock-summary-by-group.dto';
import { IncomingStock, skuWarehouseKey } from './incoming-stock';
import { physicalQuantity } from './physical-quantity';
import { ResolvedShelf, UsualShelfFields, usualShelfFields } from '../../core/services/usual-shelf';

export interface GroupStockSummaryRow extends Omit<
  StockSummaryGroupSkuDto,
  | 'currentQuantity'
  | 'onHandQuantity'
  | 'shortageQuantity'
  | 'belowSafetyStock'
  | 'variantIds'
  | 'barcodes'
  | 'unitPrice'
  | 'unitCost'
  | keyof IncomingStock
  | keyof UsualShelfFields
> {
  groupId: string | null;
  groupName: string;
  groupCode: string | null;
  onHandQty: number;
  defectiveQty: number;
  inTransferQty: number;
  returnedQty: number;
  skuCreatedAt: Date;
}

export interface GroupStockDetails {
  unitPriceBySku?: ReadonlyMap<string, number>;
  unitCostBySku?: ReadonlyMap<string, number | null>;
  supplierNameByGroup?: ReadonlyMap<string, string>;
  incomingBySkuWarehouse?: ReadonlyMap<string, IncomingStock>;
  usualShelfBySkuWarehouse?: ReadonlyMap<string, ResolvedShelf>;
}

/** DB에서 정렬·페이지 처리한 행의 순서를 유지한다. */
export function groupStockSummaries(
  rows: GroupStockSummaryRow[],
  productBySku: ReadonlyMap<string, { fileId: string | null; masterId: string }> = new Map(),
  variantIdsBySku: ReadonlyMap<string, string[]> = new Map(),
  barcodesBySku: ReadonlyMap<string, string[]> = new Map(),
  details: GroupStockDetails = {},
): StockSummaryGroupDto[] {
  const groups = new Map<string, StockSummaryGroupDto>();

  for (const row of rows) {
    const key = row.groupId === null ? `sku:${row.skuId}` : `group:${row.groupId}`;
    const registeredAt = row.skuCreatedAt.toISOString();
    let group = groups.get(key);

    if (!group) {
      group = {
        groupId: row.groupId,
        groupName: row.groupId === null ? row.skuName : row.groupName,
        groupCode: row.groupId === null ? null : row.groupCode,
        imageFileId: null,
        masterId: null,
        registeredAt,
        supplierName: details.supplierNameByGroup?.get(key) ?? null,
        skus: [],
      };
      groups.set(key, group);
    }

    if (registeredAt < group.registeredAt) {
      group.registeredAt = registeredAt;
    }

    const product = productBySku.get(row.skuId);

    if (!group.imageFileId && product?.fileId) {
      group.imageFileId = product.fileId;
      group.masterId = product.masterId;
    }

    group.masterId ??= product?.masterId ?? null;

    const currentQuantity = physicalQuantity(row);
    const incoming = details.incomingBySkuWarehouse?.get(skuWarehouseKey(row.skuId, row.warehouseId));

    group.skus.push({
      skuId: row.skuId,
      skuName: row.skuName,
      skuCode: row.skuCode,
      warehouseId: row.warehouseId,
      warehouseName: row.warehouseName,
      shelfPosition: row.shelfPosition,
      ...usualShelfFields(details.usualShelfBySkuWarehouse?.get(skuWarehouseKey(row.skuId, row.warehouseId))),
      variantIds: variantIdsBySku.get(row.skuId) ?? [],
      stockType: row.stockType,
      barcodes: barcodesBySku.get(row.skuId) ?? [],
      currentQuantity,
      onHandQuantity: row.onHandQty,
      availableQuantity: row.availableQuantity,
      unshippedQuantity: row.unshippedQuantity,
      shortageQuantity: Math.max(row.unshippedQuantity - row.onHandQty, 0),
      safetyStock: row.safetyStock,
      belowSafetyStock: row.safetyStock !== null && row.availableQuantity < row.safetyStock,
      unitPrice: details.unitPriceBySku?.get(row.skuId) ?? null,
      unitCost: details.unitCostBySku?.get(row.skuId) ?? null,
      incomingDate: incoming?.incomingDate ?? null,
      incomingApproximate: incoming?.incomingApproximate ?? false,
      incomingQuantity: incoming?.incomingQuantity ?? 0,
    });
  }

  return [...groups.values()];
}
