import { Injectable, Logger } from '@nestjs/common';
import { DbService, InjectDb } from '@app/db';
import { BadRequestError, TooManyRequestsError } from '@app/shared';
import { and, count, eq, gte } from 'drizzle-orm';
import { privacyIncidentReportImages, privacyIncidentReports, type UgcServiceSchema, type UgcTx } from '../db/schema';
import { ReportFileClient } from './clients/report-file.client';
import {
  DAMAGE_MAX,
  GLOBAL_HOURLY_LIMIT,
  MAX_IMAGE_BYTES,
  MAX_IMAGES,
  MAX_TOTAL_IMAGE_BYTES,
  NAME_MAX,
  PER_PHONE_DAILY_LIMIT,
} from './privacy-incident-reports.constants';
import { normalizeKoreanMobile, sniffImageMime, type ReportImageMime } from './report-input';
import type { SubmitReportInput } from './types';

const HOUR_MS = 60 * 60 * 1000;
const EXTENSION: Record<ReportImageMime, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp' };

interface CheckedReport {
  userId: string | null;
  name: string;
  phoneNumber: string;
  damageDescription: string | null;
  images: { buffer: Buffer; mime: ReportImageMime }[];
}

@Injectable()
export class PrivacyIncidentReportsManager {
  private readonly logger = new Logger(PrivacyIncidentReportsManager.name);

  constructor(
    @InjectDb() private readonly db: DbService<UgcServiceSchema>,
    private readonly files: ReportFileClient,
  ) {}

  /**
   * 제보 한 건을 받는다. 캡처를 먼저 올리고 행은 한 트랜잭션으로 남긴다 — 어느 쪽이든 실패하면 올린 캡처를 지우고
   * 오류를 낸다. 성공은 행이 커밋된 뒤에만 돌려준다.
   */
  async submit(input: SubmitReportInput, tx?: UgcTx): Promise<{ id: string }> {
    const report = this.check(input);
    await this.assertWithinLimits(report.phoneNumber, tx);

    const fileIds = await this.uploadAll(report.images);
    try {
      return await this.db.run(async (trx) => {
        const [created] = await trx
          .insert(privacyIncidentReports)
          .values({
            userId: report.userId,
            name: report.name,
            phoneNumber: report.phoneNumber,
            damageDescription: report.damageDescription,
            consentedAt: new Date(),
          })
          .returning({ id: privacyIncidentReports.id });
        await trx
          .insert(privacyIncidentReportImages)
          .values(fileIds.map((fileId, sortOrder) => ({ reportId: created.id, fileId, sortOrder })));
        return { id: created.id };
      }, tx);
    } catch (error) {
      await this.removeAll(fileIds);
      throw error;
    }
  }

  private check(input: SubmitReportInput): CheckedReport {
    if (input.consent !== true) throw new BadRequestError('개인정보 수집·이용에 동의해 주세요.');

    const name = input.name.trim();
    if (name.length === 0 || name.length > NAME_MAX) throw new BadRequestError('이름을 확인해 주세요.');

    const phoneNumber = normalizeKoreanMobile(input.phoneNumber);
    if (!phoneNumber) throw new BadRequestError('휴대폰 번호를 확인해 주세요.');

    const damage = input.damageDescription?.trim() ?? '';
    if (damage.length > DAMAGE_MAX) throw new BadRequestError(`피해 내용은 ${DAMAGE_MAX}자까지 적을 수 있습니다.`);

    if (input.images.length === 0) throw new BadRequestError('안내 문자 캡처를 올려 주세요.');
    if (input.images.length > MAX_IMAGES) throw new BadRequestError(`캡처는 ${MAX_IMAGES}장까지 올릴 수 있습니다.`);
    const total = input.images.reduce((sum, image) => sum + image.buffer.length, 0);
    if (input.images.some((image) => image.buffer.length > MAX_IMAGE_BYTES) || total > MAX_TOTAL_IMAGE_BYTES) {
      throw new BadRequestError('캡처 용량이 너무 큽니다.');
    }
    const images = input.images.map((image) => {
      const mime = sniffImageMime(image.buffer);
      if (!mime) throw new BadRequestError('JPG·PNG·WebP 이미지만 올릴 수 있습니다.');
      return { buffer: image.buffer, mime };
    });

    return { userId: input.userId, name, phoneNumber, damageDescription: damage.length > 0 ? damage : null, images };
  }

  /** 요청을 보내는 쪽이 스토어프론트 서버라 IP 로는 셀 수 없다 — 번호와 전체 건수로 센다. */
  private async assertWithinLimits(phoneNumber: string, tx?: UgcTx): Promise<void> {
    const now = Date.now();
    const [byPhone, overall] = await this.db.run(async (trx) => {
      const [phone] = await trx
        .select({ count: count() })
        .from(privacyIncidentReports)
        .where(
          and(
            eq(privacyIncidentReports.phoneNumber, phoneNumber),
            gte(privacyIncidentReports.createdAt, new Date(now - 24 * HOUR_MS)),
          ),
        );
      const [all] = await trx
        .select({ count: count() })
        .from(privacyIncidentReports)
        .where(gte(privacyIncidentReports.createdAt, new Date(now - HOUR_MS)));
      return [phone.count, all.count];
    }, tx);

    if (byPhone >= PER_PHONE_DAILY_LIMIT) {
      throw new TooManyRequestsError('같은 번호로 접수할 수 있는 횟수를 넘었습니다. 내일 다시 시도해 주세요.');
    }
    if (overall >= GLOBAL_HOURLY_LIMIT) {
      this.logger.error(`유출 피해제보 전체 상한 도달 — 최근 1시간 ${overall}건. 진짜 제보가 막히고 있다.`);
      throw new TooManyRequestsError('접수가 몰리고 있습니다. 잠시 뒤 다시 시도해 주세요.');
    }
  }

  private async uploadAll(images: CheckedReport['images']): Promise<string[]> {
    const results = await Promise.allSettled(
      images.map((image, index) =>
        this.files.upload(image.buffer, `capture-${index + 1}.${EXTENSION[image.mime]}`, image.mime),
      ),
    );
    const uploaded = results.flatMap((result) => (result.status === 'fulfilled' ? [result.value] : []));
    const failed = results.find((result) => result.status === 'rejected');
    if (failed) {
      await this.removeAll(uploaded);
      throw failed.reason;
    }
    return uploaded;
  }

  /** 최선 노력 — 정리가 실패해도 원래 오류를 가리지 않는다. */
  private async removeAll(fileIds: readonly string[]): Promise<void> {
    await Promise.all(
      fileIds.map((fileId) =>
        this.files.remove(fileId).catch((error: unknown) => {
          this.logger.error(
            `제보 캡처 정리 실패 fileId=${fileId}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }),
      ),
    );
  }
}
