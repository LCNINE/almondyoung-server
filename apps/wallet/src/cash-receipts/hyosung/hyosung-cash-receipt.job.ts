import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';

/** 결과 모르는 효성 발급을 확정하고, 표식·미룬 재발급이 남은 결제분을 맞춘 뒤, 놓친 발급을 줍는다. 한 걸음이 던져도 다음 걸음은 돈다. */
@Injectable()
export class HyosungCashReceiptJob {
  private readonly logger = new Logger(HyosungCashReceiptJob.name);

  constructor(private readonly hyosungCashReceipts: HyosungCashReceiptManager) {}

  @CronOnce('0 */10 * * * *', { name: 'hyosung-cash-receipt-resolve' })
  async run(): Promise<void> {
    await this.step('resolve', () => this.hyosungCashReceipts.resolvePending(50));
    await this.step('reconcile', () => this.hyosungCashReceipts.reconcileFlagged(50));
    await this.step('sweep', () => this.hyosungCashReceipts.sweepMissedIssues(50));
  }

  private async step(name: string, run: () => Promise<{ scanned: number }>): Promise<void> {
    try {
      const { scanned } = await run();
      if (scanned > 0) this.logger.log(`hyosung-cash-receipt ${name}: scanned=${scanned}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`hyosung-cash-receipt ${name} failed: ${message}`);
    }
  }
}
