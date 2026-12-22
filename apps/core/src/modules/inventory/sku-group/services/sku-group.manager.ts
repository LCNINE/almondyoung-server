import { Injectable } from '@nestjs/common';
import { and, eq } from 'drizzle-orm';
import { ConflictError, NotFoundError } from '@app/shared';
import { InjectTypedDb, DbService } from '@app/db';
import { wmsTables, wmsSchema, DbTx } from '../../schema/inventory.schema';
import { CreateSkuGroupDto, UpdateSkuGroupDto } from '../dto/create-sku-group.dto';
import { AddSkuToGroupDto, BulkAddSkusToGroupDto } from '../dto/manage-group-members.dto';
import { SkuGroupResponseDto, BulkAddSkusResponseDto, BulkAddResultItemDto } from '../dto/sku-group-response.dto';
import { SkuGroupReader } from './sku-group.reader';
import { SkuGroupMemberMovedError, SkuGroupNotEmptyError } from '../sku-group.errors';

export interface RemoveSkuGroupOptions {
  requireEmpty?: boolean;
}

export interface RemoveSkuFromGroupOptions {
  groupId?: string;
}

@Injectable()
export class SkuGroupManager {
  constructor(
    @InjectTypedDb<typeof wmsSchema>()
    private readonly dbService: DbService<typeof wmsSchema>,
    private readonly reader: SkuGroupReader,
  ) {}

  async create(createDto: CreateSkuGroupDto, tx?: DbTx): Promise<SkuGroupResponseDto> {
    return this.dbService.run(async (trx) => {
      const { skuGroups } = wmsTables;

      const groupCode = createDto.code || `G${Math.floor(100000 + Math.random() * 900000)}`;

      const [existingCode] = await trx.select().from(skuGroups).where(eq(skuGroups.code, groupCode)).limit(1);

      if (existingCode) {
        throw new ConflictError(`Group code ${groupCode} already exists`);
      }

      const [group] = await trx
        .insert(skuGroups)
        .values({
          name: createDto.name,
          code: groupCode,
          description: createDto.description ?? null,
        })
        .returning();

      return {
        id: group.id,
        name: group.name,
        code: group.code,
        description: group.description,
        memberCount: 0,
        createdAt: group.createdAt,
        updatedAt: group.updatedAt,
      };
    }, tx);
  }

  async update(groupId: string, updateDto: UpdateSkuGroupDto, tx?: DbTx): Promise<SkuGroupResponseDto> {
    return this.dbService.run(async (trx) => {
      const { skuGroups } = wmsTables;

      const [existing] = await trx.select().from(skuGroups).where(eq(skuGroups.id, groupId)).limit(1);

      if (!existing) {
        throw new NotFoundError(`SKU group ${groupId} not found`);
      }

      await trx
        .update(skuGroups)
        .set({
          ...updateDto,
          updatedAt: new Date(),
        })
        .where(eq(skuGroups.id, groupId));

      return this.reader.getById(groupId, trx);
    }, tx);
  }

  async remove(groupId: string, options: RemoveSkuGroupOptions = {}, tx?: DbTx): Promise<void> {
    return this.dbService.run(async (trx) => {
      const { skuGroups, skus } = wmsTables;

      const [group] = await trx.select().from(skuGroups).where(eq(skuGroups.id, groupId)).limit(1).for('update');

      if (!group) {
        throw new NotFoundError(`SKU group ${groupId} not found`);
      }

      if (options.requireEmpty) {
        const [activeMember] = await trx
          .select({ id: skus.id })
          .from(skus)
          .where(and(eq(skus.groupId, groupId), eq(skus.isDeleted, false)))
          .limit(1);

        if (activeMember) {
          throw new SkuGroupNotEmptyError();
        }
      }

      // ON DELETE SET NULL will detach members automatically
      await trx.delete(skuGroups).where(eq(skuGroups.id, groupId));
    }, tx);
  }

  async addSku(
    groupId: string,
    addDto: AddSkuToGroupDto,
    tx?: DbTx,
  ): Promise<{ success: boolean; skuId: string; groupId: string }> {
    return this.dbService.run(async (trx) => {
      const { skuGroups, skus } = wmsTables;

      const [group] = await trx.select().from(skuGroups).where(eq(skuGroups.id, groupId)).limit(1);

      if (!group) {
        throw new NotFoundError(`SKU group ${groupId} not found`);
      }

      const [sku] = await trx.select().from(skus).where(eq(skus.id, addDto.skuId)).limit(1);

      if (!sku) {
        throw new NotFoundError(`SKU ${addDto.skuId} not found`);
      }

      await trx
        .update(skus)
        .set({
          groupId,
          updatedAt: new Date(),
        })
        .where(eq(skus.id, addDto.skuId));

      return {
        success: true,
        skuId: addDto.skuId,
        groupId,
      };
    }, tx);
  }

  async bulkAddSkus(groupId: string, bulkDto: BulkAddSkusToGroupDto, tx?: DbTx): Promise<BulkAddSkusResponseDto> {
    return this.dbService.run(async (trx) => {
      const results: BulkAddResultItemDto[] = [];
      let successCount = 0;
      let failedCount = 0;

      for (const skuId of bulkDto.skuIds) {
        try {
          await this.addSku(groupId, { skuId }, trx);
          results.push({ skuId, success: true });
          successCount++;
        } catch (error) {
          results.push({
            skuId,
            success: false,
            error: error instanceof Error ? error.message : String(error),
          });
          failedCount++;
        }
      }

      return {
        success: successCount > 0,
        totalCount: bulkDto.skuIds.length,
        successCount,
        failedCount,
        results,
      };
    }, tx);
  }

  async removeSku(skuId: string, options: RemoveSkuFromGroupOptions = {}, tx?: DbTx): Promise<{ success: boolean }> {
    return this.dbService.run(async (trx) => {
      const { skus } = wmsTables;

      if (options.groupId) {
        const detached = await trx
          .update(skus)
          .set({ groupId: null, updatedAt: new Date() })
          .where(and(eq(skus.id, skuId), eq(skus.groupId, options.groupId)))
          .returning({ id: skus.id });

        if (detached.length > 0) {
          return { success: true };
        }

        const [existing] = await trx.select({ id: skus.id }).from(skus).where(eq(skus.id, skuId)).limit(1);

        if (!existing) {
          throw new NotFoundError(`SKU ${skuId} not found`);
        }

        throw new SkuGroupMemberMovedError();
      }

      const [sku] = await trx.select().from(skus).where(eq(skus.id, skuId)).limit(1);

      if (!sku) {
        throw new NotFoundError(`SKU ${skuId} not found`);
      }

      await trx
        .update(skus)
        .set({
          groupId: null,
          updatedAt: new Date(),
        })
        .where(eq(skus.id, skuId));

      return { success: true };
    }, tx);
  }
}
