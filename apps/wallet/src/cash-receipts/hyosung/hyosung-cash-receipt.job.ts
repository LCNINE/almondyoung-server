import { Injectable, Logger } from '@nestjs/common';
import { CronOnce } from '@app/cron-once';
import { HyosungCashReceiptManager } from './hyosung-cash-receipt.manager';

// 10분 주기가 겹치지 않게 한 회차는 8분 안에 끝낸다
const RUN_BUDGET_MS = 8 * 60 * 1000;
const AUDIT_BUDGET_MS = 30 * 60 * 1000;

/** 결과 모르는 효성 발급을 확정하고, 표식·미룬 재발급이 남은 결제분을 맞춘 뒤, 놓친 발급을 줍는다. 한 걸음이 던져도 다음 걸음은 돈다. */
@Injectable()
export class HyosungCashReceiptJob {
  private readonly logger = new Logger(HyosungCashReceiptJob.name);

  constructor(private readonly hyosungCashReceipts: HyosungCashReceiptManager) {}

  @CronOnce('0 */10 * * * *', { name: 'hyosung-cash-receipt-resolve' })
  async run(): Promise<void> {
    const deadline = Date.now() + RUN_BUDGET_MS;

    await this.step('resolve', deadline, () => this.hyosungCashReceipts.resolvePending(50, deadline));
    await this.step('reconcile', deadline, () => this.hyosungCashReceipts.reconcileFlagged(50, deadline));
    await this.step('sweep', deadline, () => this.hyosungCashReceipts.sweepMissedIssues(50, deadline));
  }

  @CronOnce('0 0 6 * * *', { name: 'hyosung-cash-receipt-audit', timeZone: 'Asia/Seoul' })
  async audit(): Promise<void> {
    const deadline = Date.now() + AUDIT_BUDGET_MS;

    const { scanned } = await this.hyosungCashReceipts.auditAgainstHyosung(deadline);
    this.logger.log(`hyosung-cash-receipt audit: scanned=${scanned}`);
  }

  private async step(name: string, deadline: number, run: () => Promise<{ scanned: number }>): Promise<void> {
    if (Date.now() >= deadline) {
      this.logger.warn(`hyosung-cash-receipt ${name} skipped: run budget spent`);

      return;
    }

    try {
      const { scanned } = await run();
      if (scanned > 0) this.logger.log(`hyosung-cash-receipt ${name}: scanned=${scanned}`);
    } catch (error: unknown) {
      const message = error instanceof Error ? error.message : String(error);
      this.logger.error(`hyosung-cash-receipt ${name} failed: ${message}`);
    }
  }
}
