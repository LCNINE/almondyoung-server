import { Module } from '@nestjs/common';
import { LabelQueueController } from './label-queue.controller';
import { LabelQueueManager } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';
import { LabelQueueService } from './label-queue.service';

@Module({
  controllers: [LabelQueueController],
  providers: [LabelQueueService, LabelQueueManager, LabelQueueReader],
})
export class LabelQueueModule {}
