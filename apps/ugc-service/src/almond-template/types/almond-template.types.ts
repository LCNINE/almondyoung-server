import { type InferSelectModel } from 'drizzle-orm';
import { almondTemplates } from '../../db/schema';

export type AlmondTemplateEntity = InferSelectModel<typeof almondTemplates>;
export type AlmondTemplateSummary = Omit<
  AlmondTemplateEntity,
  'design' | 'thumbnailSvg' | 'printCheck' | 'deletedAt' | 'deletedBy'
> & {
  kind: string | null;
  printsBack: boolean;
};
export type AdminAlmondTemplateSummary = AlmondTemplateSummary;

export interface AlmondTemplateRecord {
  productId: string;
  widthMm: number;
  heightMm: number;
  title: string;
  industry: string;
  purpose: string;
  colors: string[];
  design: Record<string, unknown>;
  thumbnailSvg: string;
}
