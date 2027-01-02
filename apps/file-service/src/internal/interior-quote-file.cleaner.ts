import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { INTERIOR_QUOTE_FILE_CONTEXT_ID } from '../database/default-file-contexts';
import { FileRepository } from '../shared/repositories/file.repository';
import { StorageService } from '../storage/storage.service';

// 신청 화면의 동의 안내에 적은 보관 기간이다. core·notification 의 정리와 같은 값이어야 한다
const RETENTION_MONTHS = 6;
const BATCH = 500;

/** 인테리어 견적 자료(계약서·현장 사진)를 원본까지 지운다. 올리기만 하고 신청하지 않은 파일도 같이 지워진다. */
@Injectable()
export class InteriorQuoteFileCleaner {
  private readonly logger = new Logger(InteriorQuoteFileCleaner.name);

  constructor(
    private readonly repo: FileRepository,
    private readonly storage: StorageService,
  ) {}

  // cron-overlap-safe: 원본 삭제와 행 삭제 모두 두 번 해도 결과가 같다.
  @Cron(CronExpression.EVERY_DAY_AT_4AM, { timeZone: 'Asia/Seoul' })
  async sweep(now = new Date()): Promise<void> {
    const cutoff = new Date(now);
    cutoff.setMonth(cutoff.getMonth() - RETENTION_MONTHS);

    for (const file of await this.repo.findCreatedBefore(INTERIOR_QUOTE_FILE_CONTEXT_ID, cutoff, BATCH)) {
      try {
        await this.storage.delete(file.tenantId, { key: file.filePath, isPublic: file.isPublic });
        await this.repo.hardDelete(file.id);
      } catch (error) {
        // 행이 남아 있으므로 다음 날 다시 지운다
        this.logger.error(`견적 자료 삭제 실패 fileId=${file.id}: ${error instanceof Error ? error.message : error}`);
      }
    }
  }
}
