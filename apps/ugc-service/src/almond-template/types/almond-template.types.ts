import { type InferSelectModel } from 'drizzle-orm';
import { almondTemplates, type AlmondTemplatePrintCheck } from '../../db/schema';

export type AlmondTemplateEntity = InferSelectModel<typeof almondTemplates>;
export type AlmondTemplateSummary = Omit<
  AlmondTemplateEntity,
  'design' | 'thumbnailSvg' | 'printCheck' | 'deletedAt' | 'deletedBy'
> & {
  kind: string | null;
  printsBack: boolean;
};
export type AdminAlmondTemplateSummary = AlmondTemplateSummary;

// core 가 템플릿을 상품으로 게시하기 전에 요청 값과 대조하는 정보
export interface AlmondTemplatePublishCheck {
  id: string;
  kind: string | null;
  widthMm: number;
  heightMm: number;
  status: AlmondTemplateEntity['status'];
  printCheck: AlmondTemplatePrintCheck | null;
}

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
