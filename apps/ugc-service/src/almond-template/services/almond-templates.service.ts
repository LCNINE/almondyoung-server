import { Injectable } from '@nestjs/common';
import { type AlmondTemplateStatus } from '../constants/almond-template.constants';
import { AlmondTemplateManager } from './almond-template.manager';
import { AlmondTemplatePreviewManager } from './almond-template-preview.manager';
import { AlmondTemplateReader } from './almond-template.reader';
import {
  type AdminAlmondTemplateDetailResponseDto,
  type AdminAlmondTemplateSummaryResponseDto,
  type AlmondTemplateDetailResponseDto,
  type AlmondTemplateSummaryResponseDto,
  type UpsertAlmondTemplateDto,
} from '../dto/almond-template.dto';
import { AlmondTemplateMapper } from '../mappers/almond-template.mapper';
import { type AlmondTemplatePublishCheck } from '../types/almond-template.types';

@Injectable()
export class AlmondTemplatesService {
  constructor(
    private readonly reader: AlmondTemplateReader,
    private readonly manager: AlmondTemplateManager,
    private readonly preview: AlmondTemplatePreviewManager,
  ) {}

  async listPublished(): Promise<AlmondTemplateSummaryResponseDto[]> {
    return (await this.reader.listPublished()).map((row) => AlmondTemplateMapper.toSummary(row));
  }
  async getPublished(id: string): Promise<AlmondTemplateDetailResponseDto> {
    return AlmondTemplateMapper.toDetail(await this.reader.findPublished(id));
  }
  getPublishedThumbnail(id: string): Promise<string> {
    return this.reader.findPublishedThumbnail(id);
  }
  getThumbnailForAdmin(id: string): Promise<string> {
    return this.reader.findThumbnail(id);
  }

  getPublishCheck(id: string): Promise<AlmondTemplatePublishCheck> {
    return this.reader.findPublishCheck(id);
  }

  async listForAdmin(): Promise<AdminAlmondTemplateSummaryResponseDto[]> {
    return (await this.reader.listAll()).map((row) => AlmondTemplateMapper.toAdminSummary(row));
  }
  async getForAdmin(id: string): Promise<AdminAlmondTemplateDetailResponseDto> {
    return AlmondTemplateMapper.toAdminDetail(await this.reader.findById(id));
  }
  async upsert(dto: UpsertAlmondTemplateDto, userId: string): Promise<AdminAlmondTemplateDetailResponseDto> {
    return AlmondTemplateMapper.toAdminDetail(
      await this.manager.upsert(dto.design, dto.thumbnailSvg, dto.status, userId, dto.id, dto.printCheck),
    );
  }
  async updateStatus(
    id: string,
    status: AlmondTemplateStatus,
    userId: string,
  ): Promise<AdminAlmondTemplateSummaryResponseDto> {
    return AlmondTemplateMapper.toAdminSummaryFromEntity(await this.manager.updateStatus(id, status, userId));
  }
  async linkProduct(id: string, productId: string, userId: string): Promise<AdminAlmondTemplateSummaryResponseDto> {
    return AlmondTemplateMapper.toAdminSummaryFromEntity(await this.manager.linkProduct(id, productId, userId));
  }
  uploadPreviewImage(id: string, accessToken: string): Promise<string> {
    return this.preview.upload(id, accessToken);
  }
  remove(id: string, userId: string): Promise<void> {
    return this.manager.remove(id, userId);
  }
}
