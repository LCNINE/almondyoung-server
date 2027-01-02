import { Injectable } from '@nestjs/common';
import { DbService, InjectDb } from '@app/db';
import { NotFoundError } from '@app/shared';
import { and, asc, count, desc, eq, ilike, inArray, isNotNull, like, ne, or, type SQL } from 'drizzle-orm';
import { privacyIncidentReportImages, privacyIncidentReports, type UgcServiceSchema, type UgcTx } from '../db/schema';
import type {
  AdminPrivacyIncidentReportDetailDto,
  AdminPrivacyIncidentReportExportRowDto,
  AdminPrivacyIncidentReportListResponseDto,
} from './dto/admin-privacy-incident-report.dto';
import type { AdminPrivacyIncidentReportQueryDto } from './dto/admin-privacy-incident-report-query.dto';

const DEFAULT_LIMIT = 50;
const PHONE_LIKE = /^[\d\s+\-.()]+$/;

/** LIKE 의 와일드카드를 글자 그대로 찾게 한다. */
const escapeLike = (value: string) => value.replace(/[\\%_]/g, (char) => `\\${char}`);

@Injectable()
export class PrivacyIncidentReportsReader {
  constructor(@InjectDb() private readonly db: DbService<UgcServiceSchema>) {}

  async list(
    query: AdminPrivacyIncidentReportQueryDto,
    tx?: UgcTx,
  ): Promise<AdminPrivacyIncidentReportListResponseDto> {
    const page = query.page ?? 1;
    const limit = query.limit ?? DEFAULT_LIMIT;
    const where = and(
      this.searchWhere(query.search),
      query.hasDamage ? isNotNull(privacyIncidentReports.damageDescription) : undefined,
    );

    return this.db.run(async (trx) => {
      const [{ total }] = await trx.select({ total: count() }).from(privacyIncidentReports).where(where);
      const rows = await trx
        .select()
        .from(privacyIncidentReports)
        .where(where)
        .orderBy(desc(privacyIncidentReports.createdAt), desc(privacyIncidentReports.id))
        .limit(limit)
        .offset((page - 1) * limit);

      const imageCounts = await this.imageCounts(
        trx,
        rows.map((row) => row.id),
      );
      const phoneCounts = await this.phoneCounts(trx, [...new Set(rows.map((row) => row.phoneNumber))]);
      return {
        data: rows.map((row) => ({
          id: row.id,
          name: row.name,
          phoneNumber: row.phoneNumber,
          hasDamage: row.damageDescription !== null,
          imageCount: imageCounts.get(row.id) ?? 0,
          samePhoneCount: phoneCounts.get(row.phoneNumber) ?? 1,
          createdAt: row.createdAt,
        })),
        total,
        page,
        limit,
      };
    }, tx);
  }

  async findDetail(id: string, tx?: UgcTx): Promise<AdminPrivacyIncidentReportDetailDto> {
    return this.db.run(async (trx) => {
      const [report] = await trx
        .select()
        .from(privacyIncidentReports)
        .where(eq(privacyIncidentReports.id, id))
        .limit(1);
      if (!report) throw new NotFoundError(`Privacy incident report not found: ${id}`);

      const images = await trx
        .select({ fileId: privacyIncidentReportImages.fileId, sortOrder: privacyIncidentReportImages.sortOrder })
        .from(privacyIncidentReportImages)
        .where(eq(privacyIncidentReportImages.reportId, id))
        .orderBy(asc(privacyIncidentReportImages.sortOrder));
      const others = await trx
        .select({
          id: privacyIncidentReports.id,
          createdAt: privacyIncidentReports.createdAt,
          damageDescription: privacyIncidentReports.damageDescription,
        })
        .from(privacyIncidentReports)
        .where(and(eq(privacyIncidentReports.phoneNumber, report.phoneNumber), ne(privacyIncidentReports.id, id)))
        .orderBy(desc(privacyIncidentReports.createdAt), desc(privacyIncidentReports.id));

      return {
        id: report.id,
        userId: report.userId,
        name: report.name,
        phoneNumber: report.phoneNumber,
        damageDescription: report.damageDescription,
        consentedAt: report.consentedAt,
        createdAt: report.createdAt,
        images,
        samePhoneReports: others.map((other) => ({
          id: other.id,
          createdAt: other.createdAt,
          hasDamage: other.damageDescription !== null,
        })),
      };
    }, tx);
  }

  /** 그 제보에 딸린 캡처인지 — 아니면 없는 것으로 답한다(다른 제보의 캡처 번호를 넣어도 열리지 않는다). */
  async assertImageOf(reportId: string, fileId: string, tx?: UgcTx): Promise<void> {
    await this.db.run(async (trx) => {
      const [image] = await trx
        .select({ id: privacyIncidentReportImages.id })
        .from(privacyIncidentReportImages)
        .where(and(eq(privacyIncidentReportImages.reportId, reportId), eq(privacyIncidentReportImages.fileId, fileId)))
        .limit(1);
      if (!image) throw new NotFoundError('Privacy incident report image not found');
    }, tx);
  }

  async exportRows(tx?: UgcTx): Promise<AdminPrivacyIncidentReportExportRowDto[]> {
    return this.db.run(async (trx) => {
      const rows = await trx
        .select()
        .from(privacyIncidentReports)
        .orderBy(desc(privacyIncidentReports.createdAt), desc(privacyIncidentReports.id));
      const imageCounts = await this.imageCounts(
        trx,
        rows.map((row) => row.id),
      );
      return rows.map((row) => ({
        id: row.id,
        name: row.name,
        phoneNumber: row.phoneNumber,
        createdAt: row.createdAt,
        damageDescription: row.damageDescription,
        imageCount: imageCounts.get(row.id) ?? 0,
      }));
    }, tx);
  }

  /** 이름 일부, 또는 숫자를 추린 번호 일부. */
  private searchWhere(search: string | undefined): SQL | undefined {
    const term = search?.trim();
    if (!term) return undefined;
    // 번호처럼 생긴 검색어일 때만 번호로도 찾는다 — 이름에 섞인 숫자로 엉뚱한 번호가 걸리지 않게.
    const digits = PHONE_LIKE.test(term) ? term.replace(/\D/g, '') : '';
    return or(
      ilike(privacyIncidentReports.name, `%${escapeLike(term)}%`),
      digits.length > 0 ? like(privacyIncidentReports.phoneNumber, `%${digits}%`) : undefined,
    );
  }

  private async imageCounts(trx: UgcTx, reportIds: readonly string[]): Promise<Map<string, number>> {
    if (reportIds.length === 0) return new Map();
    const rows = await trx
      .select({ reportId: privacyIncidentReportImages.reportId, total: count() })
      .from(privacyIncidentReportImages)
      .where(inArray(privacyIncidentReportImages.reportId, [...reportIds]))
      .groupBy(privacyIncidentReportImages.reportId);
    return new Map(rows.map((row) => [row.reportId, row.total]));
  }

  private async phoneCounts(trx: UgcTx, phoneNumbers: readonly string[]): Promise<Map<string, number>> {
    if (phoneNumbers.length === 0) return new Map();
    const rows = await trx
      .select({ phoneNumber: privacyIncidentReports.phoneNumber, total: count() })
      .from(privacyIncidentReports)
      .where(inArray(privacyIncidentReports.phoneNumber, [...phoneNumbers]))
      .groupBy(privacyIncidentReports.phoneNumber);
    return new Map(rows.map((row) => [row.phoneNumber, row.total]));
  }
}
