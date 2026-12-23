import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, inArray, like, sql } from 'drizzle-orm';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx, SkuBarcode } from '../../schema/inventory.schema';
import { CreateSkuDto, NewStockSkuDto } from '../dto/create-sku.dto';
import { UpdateSkuDto } from '../dto/update-sku.dto';
import { AddBarcodeDto } from '../dto/add-barcode.dto';
import { SkuResponseDto } from '../dto/sku-response.dto';
import { SkuCatalogReader } from './sku-catalog.reader';
import { setUsualShelf } from '../../core/services/usual-shelf';
import { ProductSellableQuantityService } from '../../product-sellable-quantity/services/product-sellable-quantity.service';
import { deliveryProfileViolation, type SkuProfileState } from '../sku-delivery-profile.rule';
import { directSupplierViolation, type SkuSupplierState } from '../sku-direct-supplier.rule';
import {
  SkuDeliveryProfileNotFoundError,
  SkuDeliveryProfileRequiredError,
  SkuDirectSupplierRequiredError,
  SkuCreationBusyError,
  SkuIdTakenError,
  SkuNameRepeatedError,
  SkuNameTakenError,
  SkuSupplierNotFoundError,
} from '../sku-catalog.errors';
import { skuNameKey, skuNameKeyColumn } from '../sku-name-key';
import { LockWait } from '../../../../platform/database/lock-wait';
import { productVariants } from '../../../catalog/schema/catalog.schema';

export interface CreateSkuOptions {
  nameReserved?: boolean;
  actorId?: string;
}

export interface CreatedSku {
  id: string;
  name: string;
  code: string;
}

export const SKU_CREATE_LOCK_WAIT_MS = 5000;

export function newSkuCreationWait(tx: Pick<DbTx, 'execute'>): LockWait {
  return new LockWait(tx, SKU_CREATE_LOCK_WAIT_MS, () => new SkuCreationBusyError());
}

@Injectable()
export class SkuCatalogManager {
  private readonly logger = new Logger(SkuCatalogManager.name);

  constructor(
    @InjectTypedDb<typeof wmsSchema>() private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: SkuCatalogReader,
    private readonly productSellableQuantity: ProductSellableQuantityService,
  ) {}

  async create(dto: CreateSkuDto, tx?: DbTx, options: CreateSkuOptions = {}): Promise<SkuResponseDto> {
    const created = await this.createBare(dto, tx, options);

    return this.reader.getById(created.id, tx);
  }

  async createBare(dto: NewStockSkuDto, tx?: DbTx, options: CreateSkuOptions = {}): Promise<CreatedSku> {
    return this.dbService.run(async (trx) => {
      if (!options.nameReserved) {
        await this.reserveNames([dto.name], trx);
      }

      const {
        supplierIds: rawSupplierIds,
        categoryIds,
        skuGroupId,
        imageUploadIds,
        primaryLocationId,
        ...skuData
      } = dto;
      const supplierIds = uniqueSorted(rawSupplierIds ?? []);
      const directSupplierIds = await this.lockDirectSuppliers(trx, supplierIds);

      // 컬럼 DEFAULT 와 같은 기본값 — 안 보내면 physical 로 들어간다
      const stockType = skuData.stockType ?? 'physical';

      await this.assertDeliveryProfile(trx, skuData.name, null, {
        stockType,
        deliveryProfileId: skuData.deliveryProfileId ?? null,
      });
      this.assertDirectSupplier(skuData.name, null, {
        stockType,
        directSupplierIds,
      });

      const [newSku] = await trx
        .insert(wmsTables.skus)
        .values({
          ...skuData,
          ...(skuGroupId && { groupId: skuGroupId }),
          code: await this.generateSkuCode(trx),
        })
        .returning();

      if (primaryLocationId) {
        await setUsualShelf(trx, { skuId: newSku.id, locationId: primaryLocationId, actorId: options.actorId });
      }

      if (supplierIds.length > 0) {
        await trx
          .insert(wmsTables.skuSuppliers)
          .values(supplierIds.map((supplierId) => ({ skuId: newSku.id, supplierId })));
      }

      if (categoryIds && categoryIds.length > 0) {
        await trx
          .insert(wmsTables.skuCategories)
          .values(categoryIds.map((categoryId) => ({ skuId: newSku.id, categoryId })));
      }

      if (imageUploadIds && imageUploadIds.length > 0) {
        const imageRecords = imageUploadIds.map((uploadId, index) => ({
          skuId: newSku.id,
          uploadId,
          isPrimary: index === 0,
          sortOrder: index,
        }));
        await trx.insert(wmsTables.skuImages).values(imageRecords);
      }

      // Create primary barcode that equals SKU code
      await trx.insert(wmsTables.skuBarcodes).values({
        skuId: newSku.id,
        barcode: newSku.code,
        isPrimary: true,
      });

      return { id: newSku.id, name: newSku.name, code: newSku.code };
    }, tx);
  }

  async createStocks(stocks: NewStockSkuDto[], tx?: DbTx): Promise<CreatedSku[]> {
    return this.dbService.run(async (trx) => {
      await this.takeCreateLock(trx, newSkuCreationWait(trx));

      const made = await this.findMadeStocks(trx, stocks);

      if (made) {
        return made;
      }

      await this.reserveNames(
        stocks.map(({ name }) => name),
        trx,
      );

      const created: CreatedSku[] = [];

      for (const stock of stocks) {
        created.push(await this.createBare(stock, trx, { nameReserved: true }));
      }

      return created;
    }, tx);
  }

  async reserveNames(names: string[], tx: DbTx, wait?: LockWait): Promise<void> {
    if (names.length === 0) {
      return;
    }

    const nameByKey = new Map<string, string>();

    for (const name of names) {
      const key = skuNameKey(name);

      if (nameByKey.has(key)) {
        throw new SkuNameRepeatedError(name);
      }

      nameByKey.set(key, name);
    }

    await this.takeCreateLock(tx, wait ?? newSkuCreationWait(tx));

    const existing = await tx
      .select({ id: wmsTables.skus.id, name: wmsTables.skus.name })
      .from(wmsTables.skus)
      .where(and(eq(wmsTables.skus.isDeleted, false), inArray(skuNameKeyColumn, [...nameByKey.keys()])))
      .orderBy(wmsTables.skus.code);
    const skuIdsByKey = new Map<string, string[]>();

    for (const sku of existing) {
      const key = skuNameKey(sku.name);
      const skuIds = skuIdsByKey.get(key) ?? [];

      skuIds.push(sku.id);
      skuIdsByKey.set(key, skuIds);
    }

    const duplicates = [...nameByKey].flatMap(([key, name]) => {
      const skuIds = skuIdsByKey.get(key);

      return skuIds ? [{ name, skuIds }] : [];
    });

    if (duplicates.length > 0) {
      throw new SkuNameTakenError(duplicates);
    }
  }

  private async lockDirectSuppliers(trx: DbTx, supplierIds: readonly string[]): Promise<string[]> {
    if (supplierIds.length === 0) {
      return [];
    }

    const wait = newSkuCreationWait(trx);
    const directSupplierIds = await wait.take(() => this.directSupplierIdsOf(trx, supplierIds));

    await wait.release();

    return directSupplierIds;
  }

  private async findMadeStocks(trx: DbTx, stocks: NewStockSkuDto[]): Promise<CreatedSku[] | null> {
    const ids = stocks.flatMap(({ id }) => (id ? [id.toLowerCase()] : []));

    if (ids.length === 0) {
      return null;
    }

    const rows = await trx
      .select({
        id: wmsTables.skus.id,
        name: wmsTables.skus.name,
        code: wmsTables.skus.code,
        isDeleted: wmsTables.skus.isDeleted,
      })
      .from(wmsTables.skus)
      .where(inArray(wmsTables.skus.id, ids));

    if (rows.length === 0) {
      return null;
    }

    if (rows.length !== stocks.length || rows.some((row) => row.isDeleted)) {
      throw new SkuIdTakenError();
    }

    const rowById = new Map(rows.map((row) => [row.id, row]));

    return ids.flatMap((id) => {
      const row = rowById.get(id);

      return row ? [{ id: row.id, name: row.name, code: row.code }] : [];
    });
  }

  private async takeCreateLock(tx: DbTx, wait: LockWait): Promise<void> {
    await wait.take(() => tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('sku-catalog:create'))`));
    await wait.release();
  }

  async update(skuId: string, dto: UpdateSkuDto, tx?: DbTx, actorId?: string): Promise<SkuResponseDto> {
    return this.dbService.run(async (trx) => {
      const {
        supplierIds: rawSupplierIds,
        categoryIds,
        skuGroupId,
        imageUploadIds,
        primaryLocationId,
        ...updateData
      } = dto;
      // undefined = 연결을 안 건드림
      const supplierIds = rawSupplierIds === undefined ? undefined : uniqueSorted(rawSupplierIds);

      const before = await this.loadProfileState(trx, skuId);
      const skuName = updateData.name ?? before.name;
      const stockType = updateData.stockType ?? before.stockType;
      await this.assertDeliveryProfile(trx, skuName, before, {
        stockType,
        // undefined = 안 건드림, null = 지움
        deliveryProfileId:
          updateData.deliveryProfileId === undefined ? before.deliveryProfileId : updateData.deliveryProfileId,
      });
      const beforeDirect = await this.linkedDirectSupplierIds(trx, skuId);
      this.assertDirectSupplier(
        skuName,
        { stockType: before.stockType, directSupplierIds: beforeDirect },
        {
          stockType,
          directSupplierIds:
            supplierIds === undefined ? beforeDirect : await this.directSupplierIdsOf(trx, supplierIds),
        },
      );

      const skuUpdatePayload = {
        ...updateData,
        ...(skuGroupId !== undefined && { groupId: skuGroupId }),
      };

      if (Object.keys(skuUpdatePayload).length > 0) {
        await trx.update(wmsTables.skus).set(skuUpdatePayload).where(eq(wmsTables.skus.id, skuId));
      }

      if (primaryLocationId !== undefined) {
        await setUsualShelf(trx, { skuId, locationId: primaryLocationId, actorId });
      }

      if (stockType !== before.stockType) {
        // allocation-settle: 재고 유형만 바뀌어 원장·예약이 그대로다 — 쇼핑몰 직배송 표시만 다시 계산한다
        await this.productSellableQuantity.recalculateAndPublishForSku(skuId, trx);
      }

      if (supplierIds !== undefined) {
        await trx.delete(wmsTables.skuSuppliers).where(eq(wmsTables.skuSuppliers.skuId, skuId));

        if (supplierIds.length > 0) {
          await trx.insert(wmsTables.skuSuppliers).values(supplierIds.map((supplierId) => ({ skuId, supplierId })));
        }
      }

      if (categoryIds !== undefined) {
        await trx.delete(wmsTables.skuCategories).where(eq(wmsTables.skuCategories.skuId, skuId));

        if (categoryIds.length > 0) {
          await trx.insert(wmsTables.skuCategories).values(categoryIds.map((categoryId) => ({ skuId, categoryId })));
        }
      }

      if (imageUploadIds !== undefined) {
        await trx.delete(wmsTables.skuImages).where(eq(wmsTables.skuImages.skuId, skuId));

        if (imageUploadIds.length > 0) {
          const imageRecords = imageUploadIds.map((uploadId, index) => ({
            skuId,
            uploadId,
            isPrimary: index === 0,
            sortOrder: index,
          }));
          await trx.insert(wmsTables.skuImages).values(imageRecords);
        }
      }

      return this.reader.getById(skuId, trx);
    }, tx);
  }

  async delete(skuId: string, tx?: DbTx): Promise<void> {
    if (!skuId || typeof skuId !== 'string') {
      throw new BadRequestError('Valid SKU ID is required');
    }

    await this.dbService.run(async (trx) => {
      const [sku] = await trx.select().from(wmsTables.skus).where(eq(wmsTables.skus.id, skuId)).limit(1);

      if (!sku) {
        throw new NotFoundError(`SKU with ID ${skuId} not found`);
      }

      const [stockAgg] = await trx
        .select({ qty: sql<number>`coalesce(sum(${wmsTables.stockLedgers.qty}),0)` })
        .from(wmsTables.stockLedgers)
        .where(eq(wmsTables.stockLedgers.skuId, skuId));

      const totalStock = stockAgg?.qty ?? 0;
      if (totalStock > 0) {
        throw new ConflictError(
          `Cannot delete SKU ${skuId}: Has active stock of ${totalStock} units. Please adjust stock to zero before deletion.`,
        );
      }

      const matchings = await trx
        .select({ productMatchingId: wmsTables.productVariantSkuLinks.productMatchingId })
        .from(wmsTables.productVariantSkuLinks)
        .innerJoin(
          wmsTables.productMatchings,
          eq(wmsTables.productMatchings.id, wmsTables.productVariantSkuLinks.productMatchingId),
        )
        .innerJoin(productVariants, eq(productVariants.id, wmsTables.productMatchings.variantId))
        .where(eq(wmsTables.productVariantSkuLinks.skuId, skuId));

      if (matchings.length > 0) {
        const matchingIds = matchings.map((m) => m.productMatchingId).join(', ');
        throw new ConflictError(
          `Cannot delete SKU ${skuId}: Used in ${matchings.length} product matching(s): ${matchingIds}. Please remove from product matchings first.`,
        );
      }

      const reservations = await trx
        .select({ id: wmsTables.stockReservations.id })
        .from(wmsTables.stockReservations)
        .where(and(eq(wmsTables.stockReservations.skuId, skuId), eq(wmsTables.stockReservations.status, 'confirmed')));

      if (reservations.length > 0) {
        throw new ConflictError(
          `Cannot delete SKU ${skuId}: Has ${reservations.length} active reservation(s). Please release all reservations first.`,
        );
      }

      const deleteResult = await trx
        .update(wmsTables.skus)
        .set({ isDeleted: true, deletedAt: new Date() })
        .where(eq(wmsTables.skus.id, skuId))
        .returning();

      if (deleteResult.length === 0) {
        throw new ConflictError(`Failed to delete SKU ${skuId}. It may have been deleted by another process.`);
      }

      this.logger.log(`SKU ${skuId} (${sku.name}) deleted successfully`);
    }, tx);
  }

  async restore(skuId: string, tx?: DbTx): Promise<SkuResponseDto> {
    if (!skuId || typeof skuId !== 'string') {
      throw new BadRequestError('Valid SKU ID is required');
    }

    return this.dbService.run(async (trx) => {
      const [sku] = await trx
        .select()
        .from(wmsTables.skus)
        .where(and(eq(wmsTables.skus.id, skuId), eq(wmsTables.skus.isDeleted, true)))
        .limit(1);

      if (!sku) {
        throw new NotFoundError(`Deleted SKU with ID ${skuId} not found. It may not exist or may not be deleted.`);
      }

      const [restored] = await trx
        .update(wmsTables.skus)
        .set({ isDeleted: false, deletedAt: null, updatedAt: new Date() })
        .where(eq(wmsTables.skus.id, skuId))
        .returning();

      if (!restored) {
        throw new ConflictError(`Failed to restore SKU ${skuId}`);
      }

      this.logger.log(`SKU ${skuId} (${sku.name}) restored successfully`);
      return this.reader.getById(skuId, trx);
    }, tx);
  }

  async addBarcode(skuId: string, dto: AddBarcodeDto, tx?: DbTx): Promise<SkuBarcode> {
    const sku = await this.reader.findById(skuId);
    if (!sku) {
      throw new NotFoundError(`SKU with ID ${skuId} not found`);
    }

    return this.dbService.run(async (trx) => {
      const [existing] = await trx
        .select()
        .from(wmsTables.skuBarcodes)
        .where(eq(wmsTables.skuBarcodes.barcode, dto.barcode))
        .limit(1);

      if (existing) {
        throw new ConflictError(`Barcode ${dto.barcode} already exists`);
      }

      const [newBarcode] = await trx
        .insert(wmsTables.skuBarcodes)
        .values({
          skuId,
          barcode: dto.barcode,
          isPrimary: false,
          packingUnit: dto.packingUnit ?? null,
        })
        .returning();

      return newBarcode;
    }, tx);
  }

  async removeBarcode(skuId: string, barcodeId: string, tx?: DbTx): Promise<void> {
    const sku = await this.reader.findById(skuId);
    if (!sku) {
      throw new NotFoundError(`SKU with ID ${skuId} not found`);
    }

    const barcode = await this.dbService.run(async (trx) => {
      const [row] = await trx
        .select()
        .from(wmsTables.skuBarcodes)
        .where(and(eq(wmsTables.skuBarcodes.id, barcodeId), eq(wmsTables.skuBarcodes.skuId, skuId)))
        .limit(1);
      return row;
    }, tx);

    if (!barcode) {
      throw new NotFoundError(`Barcode with ID ${barcodeId} not found for SKU ${skuId}`);
    }

    if (barcode.isPrimary) {
      throw new BadRequestError('Cannot remove primary barcode');
    }

    await this.dbService.run(
      async (trx) => trx.delete(wmsTables.skuBarcodes).where(eq(wmsTables.skuBarcodes.id, barcodeId)),
      tx,
    );

    this.logger.log(`Barcode ${barcodeId} removed from SKU ${skuId}`);
  }

  /** 규칙 위반이면 던진다. 프로필 id 가 있으면 존재부터 확인한다 — 없으면 FK 위반이 500 이 된다. */
  private async assertDeliveryProfile(
    trx: DbTx,
    skuName: string,
    before: SkuProfileState | null,
    after: SkuProfileState,
  ): Promise<void> {
    if (after.deliveryProfileId && after.deliveryProfileId !== before?.deliveryProfileId) {
      const [profile] = await trx
        .select({ id: wmsTables.deliveryProfiles.id })
        .from(wmsTables.deliveryProfiles)
        .where(eq(wmsTables.deliveryProfiles.id, after.deliveryProfileId))
        .limit(1);
      if (!profile) {
        throw new SkuDeliveryProfileNotFoundError(`배송 프로필을 찾을 수 없습니다: ${after.deliveryProfileId}`);
      }
    }
    if (deliveryProfileViolation(before, after)) {
      throw new SkuDeliveryProfileRequiredError(
        `재고 유형 ${after.stockType} 인 SKU(${skuName})는 배송 프로필이 필요합니다`,
      );
    }
  }

  private assertDirectSupplier(skuName: string, before: SkuSupplierState | null, after: SkuSupplierState): void {
    if (directSupplierViolation(before, after)) {
      throw new SkuDirectSupplierRequiredError(
        `직배 SKU(${skuName})는 직배 공급사 하나에 연결돼야 합니다 (지금 ${after.directSupplierIds.length}곳)`,
      );
    }
  }

  /**
   * 주어진 공급사 중 직배 공급사(정렬). 모르는 id 는 400 — 안 보면 FK 위반이 500 으로 샌다.
   * FOR SHARE: 판정과 연결 쓰기 사이에 공급사가 «직배 아님»으로 바뀌지 못하게 한다(공급사 쪽은 FOR UPDATE 로 먼저 잡는다).
   */
  private async directSupplierIdsOf(trx: DbTx, supplierIds: readonly string[]): Promise<string[]> {
    if (supplierIds.length === 0) return [];
    const rows = await trx
      .select({ id: wmsTables.suppliers.id, isDirectDelivery: wmsTables.suppliers.isDirectDelivery })
      .from(wmsTables.suppliers)
      .where(inArray(wmsTables.suppliers.id, [...supplierIds]))
      .orderBy(wmsTables.suppliers.id)
      .for('share');
    const found = new Set(rows.map((row) => row.id));
    const missing = supplierIds.filter((id) => !found.has(id));
    if (missing.length > 0) throw new SkuSupplierNotFoundError(`공급사를 찾을 수 없습니다: ${missing.join(', ')}`);
    return rows.filter((row) => row.isDirectDelivery).map((row) => row.id);
  }

  /** 지금 연결된 직배 공급사(정렬). */
  private async linkedDirectSupplierIds(trx: DbTx, skuId: string): Promise<string[]> {
    const rows = await trx
      .select({ id: wmsTables.suppliers.id })
      .from(wmsTables.skuSuppliers)
      .innerJoin(wmsTables.suppliers, eq(wmsTables.suppliers.id, wmsTables.skuSuppliers.supplierId))
      .where(and(eq(wmsTables.skuSuppliers.skuId, skuId), eq(wmsTables.suppliers.isDirectDelivery, true)))
      .orderBy(wmsTables.suppliers.id)
      .for('share', { of: wmsTables.suppliers });
    return rows.map((row) => row.id);
  }

  private async loadProfileState(trx: DbTx, skuId: string): Promise<SkuProfileState & { name: string }> {
    const [row] = await trx
      .select({
        name: wmsTables.skus.name,
        stockType: wmsTables.skus.stockType,
        deliveryProfileId: wmsTables.skus.deliveryProfileId,
      })
      .from(wmsTables.skus)
      .where(eq(wmsTables.skus.id, skuId))
      .for('update');
    if (!row) throw new NotFoundError(`SKU not found: ${skuId}`);
    return row;
  }

  private async generateSkuCode(tx: DbTx): Promise<string> {
    const prefix = 'P';

    const [lastSku] = await tx
      .select({ code: wmsTables.skus.code })
      .from(wmsTables.skus)
      .where(like(wmsTables.skus.code, `${prefix}%`))
      .orderBy(desc(wmsTables.skus.code))
      .limit(1);

    let nextNumber = 1;
    if (lastSku) {
      const numericPart = lastSku.code.substring(prefix.length);
      const lastNumber = parseInt(numericPart, 10);
      if (!isNaN(lastNumber)) {
        nextNumber = lastNumber + 1;
      }
    }

    return `${prefix}${String(nextNumber).padStart(5, '0')}`;
  }
}

function uniqueSorted(values: readonly string[]): string[] {
  return [...new Set(values)].sort();
}
