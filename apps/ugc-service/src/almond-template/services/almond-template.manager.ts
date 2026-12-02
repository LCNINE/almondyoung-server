import { Injectable } from '@nestjs/common';
import { BadRequestError, ConflictError, NotFoundError } from '@app/shared';
import { DbService, InjectDb } from '@app/db';
import { and, eq, isNull, sql } from 'drizzle-orm';
import { almondTemplates, type AlmondTemplatePrintCheck, type UgcServiceSchema, type UgcTx } from '../../db/schema';
import {
  ALMOND_TEMPLATE_DEFAULT_INDUSTRY,
  ALMOND_TEMPLATE_DEFAULT_PURPOSE,
  ALMOND_TEMPLATE_MAX_LAYERS_PER_SIDE,
  ALMOND_TEMPLATE_MAX_TAG_LENGTH,
  ALMOND_TEMPLATE_MAX_THUMBNAIL_LENGTH,
  ALMOND_TEMPLATE_MAX_TITLE_LENGTH,
  ALMOND_TEMPLATE_MIN_SIZE_MM,
  type AlmondTemplateStatus,
} from '../constants/almond-template.constants';
import { isUniqueViolation } from '../../shop-listings/shop-listing.util';
import { CorePrintCatalogClient } from '../clients/core-print-catalog.client';
import { type AlmondTemplateEntity, type AlmondTemplateRecord } from '../types/almond-template.types';

const TITLE_UNIQUE_CONSTRAINT = 'almond_templates_product_size_title_unique';
const INT4_MAX = 2_147_483_647;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SVG_START = /^\s*(?:<\?xml[^>]*\?>\s*)?<svg[\s>]/i;
const SVG_UNSAFE = /<script|\son[a-z]+\s*=/i;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function isSizeMm(value: unknown): value is number {
  return (
    typeof value === 'number' && Number.isInteger(value) && value >= ALMOND_TEMPLATE_MIN_SIZE_MM && value <= INT4_MAX
  );
}

export function readLayers(value: unknown): Record<string, unknown>[] | null {
  if (!Array.isArray(value)) return null;
  const layers = value.filter(isRecord);
  return layers.length === value.length ? layers : null;
}

function readTag(design: Record<string, unknown>, field: 'industry' | 'purpose', fallback: string): string {
  if (!(field in design)) return fallback;
  const value = design[field];
  if (typeof value !== 'string' || value.length > ALMOND_TEMPLATE_MAX_TAG_LENGTH) {
    throw new BadRequestError(`시안 ${field} 값이 올바르지 않습니다.`);
  }
  return value;
}

export function parseAlmondTemplate(design: Record<string, unknown>, thumbnailSvg: string): AlmondTemplateRecord {
  const { productId, widthMm, heightMm, title } = design;
  if (typeof productId !== 'string' || !UUID.test(productId)) {
    throw new BadRequestError('상품 ID 가 올바르지 않습니다.');
  }

  const front = readLayers(design.front);
  const back = readLayers(design.back);
  if (design.version !== 1 || !front || !back) {
    throw new BadRequestError('지원하지 않는 디자인입니다.');
  }
  if (front.length === 0 && back.length === 0) {
    throw new BadRequestError('빈 시안은 저장할 수 없습니다.');
  }
  if (front.length > ALMOND_TEMPLATE_MAX_LAYERS_PER_SIDE || back.length > ALMOND_TEMPLATE_MAX_LAYERS_PER_SIDE) {
    throw new BadRequestError('레이어가 너무 많습니다.');
  }
  if (!isSizeMm(widthMm) || !isSizeMm(heightMm)) {
    throw new BadRequestError('크기가 올바르지 않습니다.');
  }

  const trimmedTitle = typeof title === 'string' ? title.trim() : '';
  if (!trimmedTitle || trimmedTitle.length > ALMOND_TEMPLATE_MAX_TITLE_LENGTH) {
    throw new BadRequestError('시안 이름이 올바르지 않습니다.');
  }

  const industry = readTag(design, 'industry', ALMOND_TEMPLATE_DEFAULT_INDUSTRY);
  const purpose = readTag(design, 'purpose', ALMOND_TEMPLATE_DEFAULT_PURPOSE);

  const colors = [
    ...new Set(
      [
        design.background,
        isRecord(design.backBackground) ? design.backBackground.background : undefined,
        ...front.map((layer) => layer.fill),
        ...back.map((layer) => layer.fill),
      ]
        .filter((value): value is string => typeof value === 'string' && HEX_COLOR.test(value))
        .map((value) => value.toLowerCase()),
    ),
  ];

  if (
    thumbnailSvg.length > ALMOND_TEMPLATE_MAX_THUMBNAIL_LENGTH ||
    !SVG_START.test(thumbnailSvg) ||
    SVG_UNSAFE.test(thumbnailSvg)
  ) {
    throw new BadRequestError('썸네일 SVG 가 올바르지 않습니다.');
  }

  const normalizedProductId = productId.toLowerCase();

  return {
    productId: normalizedProductId,
    widthMm,
    heightMm,
    title: trimmedTitle,
    industry,
    purpose,
    colors,
    design: { ...design, productId: normalizedProductId, title: trimmedTitle },
    thumbnailSvg,
  };
}

@Injectable()
export class AlmondTemplateManager {
  constructor(
    @InjectDb() private readonly db: DbService<UgcServiceSchema>,
    private readonly core: CorePrintCatalogClient,
  ) {}

  async upsert(
    design: Record<string, unknown>,
    thumbnailSvg: string,
    status: AlmondTemplateStatus,
    userId: string,
    id?: string,
    check?: Pick<AlmondTemplatePrintCheck, 'issues' | 'warnings'>,
    tx?: UgcTx,
  ): Promise<AlmondTemplateEntity> {
    const record = parseAlmondTemplate(design, thumbnailSvg);
    const printCheck = check
      ? { issues: check.issues, warnings: check.warnings, checkedAt: new Date().toISOString() }
      : null;

    try {
      return await this.db.run(async (trx) => {
        if (!id) {
          const [created] = await trx
            .insert(almondTemplates)
            .values({ ...record, printCheck, status, createdBy: userId, updatedBy: userId })
            .returning();
          return created;
        }
        // 연결 상품은 linkProduct 만 바꾼다. 게시 전에 열어 둔 편집기가 옛 productId 를 실어 저장해도 연결이 되돌아가지 않게 행의 값을 유지한다
        const [updated] = await trx
          .update(almondTemplates)
          .set({
            ...record,
            printCheck,
            productId: sql`${almondTemplates.productId}`,
            design: sql`jsonb_set(${JSON.stringify(record.design)}::jsonb, '{productId}', to_jsonb(${almondTemplates.productId}))`,
            updatedBy: userId,
            updatedAt: new Date(),
          })
          .where(and(eq(almondTemplates.id, id), isNull(almondTemplates.deletedAt)))
          .returning();
        if (!updated) throw new NotFoundError(`Almond template not found: ${id}`);
        return updated;
      }, tx);
    } catch (error) {
      if (isUniqueViolation(error, TITLE_UNIQUE_CONSTRAINT)) {
        throw new ConflictError(`같은 상품·크기에 「${record.title}」 시안이 이미 있습니다.`);
      }
      throw error;
    }
  }

  async updateStatus(
    id: string,
    status: AlmondTemplateStatus,
    userId: string,
    tx?: UgcTx,
  ): Promise<AlmondTemplateEntity> {
    return this.db.run(async (trx) => {
      const [row] = await trx
        .update(almondTemplates)
        .set({ status, updatedBy: userId, updatedAt: new Date() })
        .where(and(eq(almondTemplates.id, id), isNull(almondTemplates.deletedAt)))
        .returning();
      if (!row) throw new NotFoundError(`Almond template not found: ${id}`);
      return row;
    }, tx);
  }

  async linkProduct(id: string, productId: string, userId: string, tx?: UgcTx): Promise<AlmondTemplateEntity> {
    if (!UUID.test(productId)) throw new BadRequestError('상품 ID 가 올바르지 않습니다.');
    const normalized = productId.toLowerCase();

    const current = await this.db.run(async (trx) => {
      const [row] = await trx
        .select()
        .from(almondTemplates)
        .where(and(eq(almondTemplates.id, id), isNull(almondTemplates.deletedAt)))
        .limit(1);
      if (!row) throw new NotFoundError(`Almond template not found: ${id}`);
      return row;
    }, tx);
    if (current.productId === normalized && current.status === 'published') return current;

    // 연결하면 그 상품 상세가 템플릿 상세로 바뀌므로, core 가 이 템플릿으로 게시한 상품에만 잇는다
    const claimed = await this.core.claimedMaster(id);
    if (claimed?.toLowerCase() !== normalized) {
      throw new ConflictError('이 템플릿으로 게시한 상품에만 연결할 수 있습니다.');
    }

    try {
      return await this.db.run(async (trx) => {
        // 읽은 design 을 다시 쓰지 않고 SQL 에서 productId 키만 바꿔, 사이에 끼어든 저장을 덮지 않는다
        const [linked] = await trx
          .update(almondTemplates)
          .set({
            productId: normalized,
            design: sql`jsonb_set(${almondTemplates.design}, '{productId}', to_jsonb(${normalized}::text))`,
            status: 'published',
            updatedBy: userId,
            updatedAt: new Date(),
          })
          .where(and(eq(almondTemplates.id, id), isNull(almondTemplates.deletedAt)))
          .returning();
        if (!linked) throw new NotFoundError(`Almond template not found: ${id}`);
        return linked;
      }, tx);
    } catch (error) {
      if (isUniqueViolation(error, TITLE_UNIQUE_CONSTRAINT)) {
        throw new ConflictError('연결하려는 상품에 같은 크기·이름의 시안이 이미 있습니다.');
      }
      throw error;
    }
  }

  async remove(id: string, userId: string, tx?: UgcTx): Promise<void> {
    await this.db.run(async (trx) => {
      const deleted = await trx
        .update(almondTemplates)
        .set({ deletedAt: new Date(), deletedBy: userId })
        .where(and(eq(almondTemplates.id, id), isNull(almondTemplates.deletedAt)))
        .returning({ id: almondTemplates.id });
      if (deleted.length === 0) throw new NotFoundError(`Almond template not found: ${id}`);
    }, tx);
  }
}
