import { Module } from '@nestjs/common';
import { SharedModule } from '../../inventory/shared/shared.module';
import { SalesOrderModule } from '../../sales-order/sales-order.module';
import { RefundWaitController } from './refund-wait.controller';
import { RefundWaitCron } from './refund-wait.cron';
import { RefundWaitManager } from './refund-wait.manager';
import { RefundWaitRepository } from './refund-wait.repository';

@Module({
  imports: [SharedModule, SalesOrderModule],
  controllers: [RefundWaitController],
  providers: [RefundWaitRepository, RefundWaitManager, RefundWaitCron],
})
export class RefundWaitModule {}
