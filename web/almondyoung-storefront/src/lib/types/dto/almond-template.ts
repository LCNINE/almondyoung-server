export type AlmondTemplateStatus = "draft" | "published"

export type AlmondTemplateDesignDto = Record<string, unknown>

export interface AlmondTemplateSummaryDto {
  id: string
  title: string
  productId: string
  size: string
  colors: string[]
  industry: string | null
  purpose: string | null
  kind?: string | null
  updatedAt: string
}

export interface AlmondTemplateCategoryDto {
  id: string
  name: string
  description: string | null
  imageFileId: string
  kind: string
  sortOrder: number
  isVisible: boolean
  updatedAt: string
}

export interface AlmondTemplateDetailDto extends AlmondTemplateSummaryDto {
  design: AlmondTemplateDesignDto
}

export interface AdminAlmondTemplateSummaryDto extends AlmondTemplateSummaryDto {
  status: AlmondTemplateStatus
  createdBy: string
  createdAt: string
}

export interface AdminAlmondTemplateDetailDto extends AdminAlmondTemplateSummaryDto {
  design: AlmondTemplateDesignDto
}

export interface AlmondTemplatePrintCheckDto {
  issues: string[]
  warnings: string[]
}

export interface UpsertAlmondTemplateDto {
  id?: string
  design: AlmondTemplateDesignDto
  thumbnailSvg: string
  status: AlmondTemplateStatus
  printCheck?: AlmondTemplatePrintCheckDto
}

export interface AlmondSavedDesignSummaryDto {
  id: string
  title: string
  productId: string
  size: string
  updatedAt: string
}

export interface AlmondSavedDesignDetailDto extends AlmondSavedDesignSummaryDto {
  design: AlmondTemplateDesignDto
}

export interface UpsertAlmondSavedDesignDto {
  id?: string
  design: AlmondTemplateDesignDto
  thumbnailSvg: string
}

export const ALMOND_FONTS_TAG = "almond-fonts"

export interface AlmondFontDto {
  id: string
  name: string
  fileId: string
  family: string
  format: "ttf" | "otf" | "woff" | "woff2"
}
