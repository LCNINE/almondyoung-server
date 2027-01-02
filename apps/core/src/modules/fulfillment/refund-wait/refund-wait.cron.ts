import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { RefundWaitManager } from './refund-wait.manager';

@Injectable()
export class RefundWaitCron {
  private readonly logger = new Logger(RefundWaitCron.name);
  private running = false;

  constructor(private readonly manager: RefundWaitManager) {}

  @CronOnce('* * * * *', { name: 'sales-order-refund-wait' })
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const closed = await this.manager.settleDue();
      if (closed > 0) this.logger.log(`환불 대기 ${closed}건 종료`);
    } catch (error) {
      this.logger.error(
        `sales-order-refund-wait failed: ${error instanceof Error ? error.message : String(error)}`,
        error instanceof Error ? error.stack : undefined,
      );
    } finally {
      this.running = false;
    }
  }
}
