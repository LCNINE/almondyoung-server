import type { InferSelectModel } from 'drizzle-orm';
import type { privacyIncidentReportImages, privacyIncidentReports } from '../db/schema';

export type PrivacyIncidentReportRow = InferSelectModel<typeof privacyIncidentReports>;
export type PrivacyIncidentReportImageRow = InferSelectModel<typeof privacyIncidentReportImages>;

export interface ReportImageInput {
  buffer: Buffer;
  originalName: string;
}

export interface SubmitReportInput {
  /** 로그인한 채 낸 경우만. */
  userId: string | null;
  name: string;
  phoneNumber: string;
  damageDescription?: string;
  consent: boolean;
  images: ReportImageInput[];
}
