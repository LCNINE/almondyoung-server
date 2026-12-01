import { Injectable } from '@nestjs/common';
import { ChannelRunStart, OrderPollerOrchestrator } from './order-poller.orchestrator';
import { ChannelOrderCollectionStatus, OrderCollectionStatusReader } from './order-collection-status.reader';
import { SyncableChannel } from './syncable-channels';

@Injectable()
export class OrderCollectionRunService {
  constructor(
    private readonly orderPoller: OrderPollerOrchestrator,
    private readonly statusReader: OrderCollectionStatusReader,
  ) {}

  listStatus(): Promise<ChannelOrderCollectionStatus[]> {
    return this.statusReader.list();
  }

  start(channel: SyncableChannel): Promise<ChannelRunStart> {
    return this.orderPoller.startChannelRun(channel);
  }
}
