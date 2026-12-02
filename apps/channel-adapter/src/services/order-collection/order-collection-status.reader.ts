import { Injectable, Logger } from '@nestjs/common';
import { DbService } from '@app/db';
import { channelAdapterSchema } from '../../schema';
import { SalesChannelClient } from '../clients/sales-channel.client';
import { SyncStatusService } from '../sync-status.service';
import { findRunningChannelCycles } from './channel-cycle-lock';
import { OrderCollectionFailureService } from './order-collection-failure.service';
import { errorMessage } from './order-processing-stage.error';
import { syncErrorLabel } from './sync-error-label';
import { SYNCABLE_CHANNELS, SyncableChannel } from './syncable-channels';

export const ORDER_COLLECTION_STATUSES = ['never', 'in_progress', 'interrupted', 'success', 'failed'] as const;
export type OrderCollectionStatus = (typeof ORDER_COLLECTION_STATUSES)[number];

export interface ChannelOrderCollectionStatus {
  channel: SyncableChannel;
  active: boolean | null;
  running: boolean;
  lastRunAt: string | null;
  lastSuccessAt: string | null;
  status: OrderCollectionStatus;
  lastErrorMessage: string | null;
  quarantined: number;
}

@Injectable()
export class OrderCollectionStatusReader {
  private readonly logger = new Logger(OrderCollectionStatusReader.name);

  constructor(
    private readonly db: DbService<typeof channelAdapterSchema>,
    private readonly syncStatus: SyncStatusService,
    private readonly failures: OrderCollectionFailureService,
    private readonly salesChannels: SalesChannelClient,
  ) {}

  async list(): Promise<ChannelOrderCollectionStatus[]> {
    const activeSites = await this.findActiveSites();
    const runningBefore = await findRunningChannelCycles(this.db, SYNCABLE_CHANNELS);
    const rows = await Promise.all(
      SYNCABLE_CHANNELS.map(async (channel) => ({
        channel,
        record: await this.syncStatus.getSyncStatus(channel, 'orders'),
        quarantined: (await this.failures.summarizeQuarantined({ channel })).quarantined,
      })),
    );
    // 행을 읽는 사이에 시작한 주기를 중단으로 읽지 않으려고 한 번 더 본다.
    const runningAfter = await findRunningChannelCycles(this.db, SYNCABLE_CHANNELS);

    return rows.map(({ channel, record, quarantined }) => {
      const running = runningBefore.has(channel) || runningAfter.has(channel);
      const status = this.toStatus(record?.status, running);
      // lastSyncAt 은 주문 시각 기준 워터마크라 새 주문이 없으면 멈춘다. 확인한 시각은 updatedAt 이다.
      const lastRunAt = record?.updatedAt?.toISOString() ?? null;

      return {
        channel,
        active: activeSites ? activeSites.has(channel) : null,
        running,
        lastRunAt,
        lastSuccessAt: status === 'success' ? lastRunAt : null,
        status,
        lastErrorMessage: syncErrorLabel(record?.lastErrorMessage ?? null),
        quarantined,
      };
    });
  }

  private async findActiveSites(): Promise<Set<string> | null> {
    try {
      return new Set(await this.salesChannels.getActiveSites());
    } catch (error) {
      this.logger.warn(`활성 판매채널 조회에 실패해 수집 상태에 활성 여부를 싣지 않는다: ${errorMessage(error)}`);

      return null;
    }
  }

  private toStatus(status: string | undefined, running: boolean): OrderCollectionStatus {
    switch (status) {
      case 'success':
      case 'failed':
        return status;
      case 'in_progress':
        return running ? 'in_progress' : 'interrupted';
      default:
        return 'never';
    }
  }
}
