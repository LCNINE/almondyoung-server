import { Injectable } from '@nestjs/common';
import { BadRequestError, NotFoundError } from '@app/shared';
import { FileRepository } from '../shared/repositories/file.repository';
import { StorageService } from '../storage/storage.service';
import { INTERIOR_TOUR_SITE_CONTEXT_ID } from '../database/default-file-contexts';
import { fileBelongsTo, type RequestTenantId } from '../tenancy/request-tenant';
import { readSiteArchive } from './site-archive';

export interface ExtractSiteResult {
  siteUrl: string;
  fileName: string;
  sizeBytes: number;
}

const INDEX_PATH = 'index.html';

@Injectable()
export class InteriorSiteService {
  constructor(
    private readonly repo: FileRepository,
    private readonly storage: StorageService,
  ) {}

  async extract(fileId: string, tenant: RequestTenantId): Promise<ExtractSiteResult> {
    const file = await this.repo.findById(fileId);
    if (
      !file ||
      file.status !== 'active' ||
      file.contextId !== INTERIOR_TOUR_SITE_CONTEXT_ID ||
      !fileBelongsTo(file, tenant)
    ) {
      throw new NotFoundError('File not found');
    }

    const archive = await this.storage.read(tenant, { key: file.filePath, isPublic: true });
    const files = await readSiteArchive(archive);
    if (!files.some((entry) => entry.path === INDEX_PATH)) {
      throw new BadRequestError('압축 파일에 index.html 이 없습니다');
    }

    let siteUrl = '';
    for (const entry of files) {
      const uploaded = await this.storage.upload(tenant, {
        key: `interior/sites/${fileId}/${entry.path}`,
        buffer: entry.body,
        contentType: entry.contentType,
        isPublic: true,
      });
      if (entry.path === INDEX_PATH) siteUrl = uploaded.url;
    }

    return { siteUrl, fileName: file.originalName, sizeBytes: file.size };
  }
}
