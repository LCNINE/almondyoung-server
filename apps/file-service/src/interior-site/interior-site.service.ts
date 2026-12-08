import { Injectable } from '@nestjs/common';
import { ConflictError, NotFoundError } from '@app/shared';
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

  // ponytail: 프로세스당 하나만 풀어 메모리를 zip 하나 + 풀린 파일로 묶는다. 동시에 올려야 하면 항목마다 풀자마자 올리게 바꾼다
  private extracting = false;

  async extract(fileId: string, tenant: RequestTenantId): Promise<ExtractSiteResult> {
    if (this.extracting) {
      throw new ConflictError('다른 투어 사이트를 푸는 중입니다. 잠시 뒤 다시 올려 주세요');
    }

    this.extracting = true;

    try {
      return await this.unpackAndUpload(fileId, tenant);
    } finally {
      this.extracting = false;
    }
  }

  private async unpackAndUpload(fileId: string, tenant: RequestTenantId): Promise<ExtractSiteResult> {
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
