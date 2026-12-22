// pim master id → medusa product id 매핑 관리

import { Injectable, Logger } from '@nestjs/common';
import { DbService, type TxFor } from '@app/db';
import { eq } from 'drizzle-orm';
import { pimMedusaMappings } from '../../schema';
import type { PimMedusaMapping, NewPimMedusaMapping, UpdatePimMedusaMapping, ChannelAdapterSchema } from '../../types';

@Injectable()
export class PimMedusaMappingRepository {
  private readonly logger = new Logger(PimMedusaMappingRepository.name);

  constructor(private readonly dbService: DbService<ChannelAdapterSchema>) {}

  // pim master id로 매핑 조회
  async findByPimMasterId(pimMasterId: string, tx?: TxFor<ChannelAdapterSchema>): Promise<PimMedusaMapping | null> {
    const [mapping] = await (tx ?? this.dbService.db)
      .select()
      .from(pimMedusaMappings)
      .where(eq(pimMedusaMappings.pimMasterId, pimMasterId))
      .limit(1);

    return mapping || null;
  }

  // medusa product id로 매핑 조회
  async findByMedusaProductId(medusaProductId: string): Promise<PimMedusaMapping | null> {
    const [mapping] = await this.dbService.db
      .select()
      .from(pimMedusaMappings)
      .where(eq(pimMedusaMappings.medusaProductId, medusaProductId))
      .limit(1);

    return mapping || null;
  }

  // 매핑 생성
  async create(data: NewPimMedusaMapping, tx?: TxFor<ChannelAdapterSchema>): Promise<PimMedusaMapping> {
    const [mapping] = await (tx ?? this.dbService.db).insert(pimMedusaMappings).values(data).returning();

    this.logger.log(`Created mapping: ${data.pimMasterId} → ${data.medusaProductId}`);
    return mapping;
  }

  // 매핑 업데이트
  async update(
    pimMasterId: string,
    data: UpdatePimMedusaMapping,
    tx?: TxFor<ChannelAdapterSchema>,
  ): Promise<PimMedusaMapping> {
    const [mapping] = await (tx ?? this.dbService.db)
      .update(pimMedusaMappings)
      .set({
        ...data,
        updatedAt: new Date(),
      })
      .where(eq(pimMedusaMappings.pimMasterId, pimMasterId))
      .returning();

    return mapping;
  }

  async upsertDraftedProduct(
    pimMasterId: string,
    medusaProductId: string,
    tx?: TxFor<ChannelAdapterSchema>,
  ): Promise<void> {
    const drafted = {
      medusaProductId,
      medusaHandle: pimMasterId,
      lastSyncAction: 'updated' as const,
      lastSyncedAt: new Date(),
    };

    await (tx ?? this.dbService.db)
      .insert(pimMedusaMappings)
      .values({ pimMasterId, ...drafted })
      .onConflictDoUpdate({
        target: pimMedusaMappings.pimMasterId,
        set: { ...drafted, updatedAt: new Date() },
      });
  }

  // 동기화 성공 기록
  async recordSuccess(
    pimMasterId: string,
    data: {
      pimVersionId: string;
      pimVersion: number;
      medusaProductId: string;
      medusaHandle: string;
      action: 'created' | 'updated';
      syncedPriceListIds?: string[];
    },
    tx?: TxFor<ChannelAdapterSchema>,
  ): Promise<void> {
    const existing = await this.findByPimMasterId(pimMasterId, tx);

    if (!existing) {
      // 신규 생성
      await this.create(
        {
          pimMasterId,
          pimVersionId: data.pimVersionId,
          pimVersion: data.pimVersion,
          medusaProductId: data.medusaProductId,
          medusaHandle: data.medusaHandle,
          syncStatus: 'synced',
          lastSyncAction: data.action,
          syncErrorCount: 0,
          lastSyncError: null,
          ...(data.syncedPriceListIds ? { syncedPriceListIds: data.syncedPriceListIds } : {}),
        },
        tx,
      );
    } else {
      // 업데이트
      await this.update(
        pimMasterId,
        {
          pimVersionId: data.pimVersionId,
          pimVersion: data.pimVersion,
          medusaProductId: data.medusaProductId,
          medusaHandle: data.medusaHandle,
          syncStatus: 'synced',
          lastSyncedAt: new Date(),
          lastSyncAction: data.action,
          syncErrorCount: 0, // 성공 시 에러 카운트 리셋
          lastSyncError: null,
          ...(data.syncedPriceListIds ? { syncedPriceListIds: data.syncedPriceListIds } : {}),
        },
        tx,
      );
    }
  }

  // 동기화 실패 기록
  async recordFailure(
    pimMasterId: string,
    data: {
      pimVersionId: string;
      pimVersion: number;
      error: string;
      syncedPriceListIds?: string[];
    },
    tx?: TxFor<ChannelAdapterSchema>,
  ): Promise<void> {
    const existing = await this.findByPimMasterId(pimMasterId, tx);

    if (!existing) {
      // 신규 생성 (실패)
      await this.create(
        {
          pimMasterId,
          pimVersionId: data.pimVersionId,
          pimVersion: data.pimVersion,
          medusaProductId: null,
          medusaHandle: null,
          syncStatus: 'failed',
          syncErrorCount: 1,
          lastSyncError: data.error,
          ...(data.syncedPriceListIds ? { syncedPriceListIds: data.syncedPriceListIds } : {}),
        },
        tx,
      );
    } else {
      // 업데이트(에러 카운트 증가)
      await this.update(
        pimMasterId,
        {
          pimVersionId: data.pimVersionId,
          pimVersion: data.pimVersion,
          syncStatus: 'failed',
          lastSyncedAt: new Date(),
          syncErrorCount: (existing.syncErrorCount || 0) + 1,
          lastSyncError: data.error,
          ...(data.syncedPriceListIds ? { syncedPriceListIds: data.syncedPriceListIds } : {}),
        },
        tx,
      );
    }
  }

  // 동일 버전 중복 처리 방지: 이미 반영된 버전이면 skip
  async shouldProcessVersionId(pimMasterId: string, newVersionId: string): Promise<boolean> {
    const existing = await this.findByPimMasterId(pimMasterId);

    if (!existing || !existing.pimVersionId) {
      // 매핑이 없거나 버전 정보가 없으면 처리
      return true;
    }

    if (newVersionId === existing.pimVersionId) {
      this.logger.warn(`Skipping duplicate event: ${pimMasterId} (versionId: ${newVersionId})`);
      return false;
    }

    return true;
  }
}
