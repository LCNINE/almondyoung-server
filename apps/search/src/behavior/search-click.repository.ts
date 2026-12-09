import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { OpenSearchService } from '../opensearch.service';
import {
  CLICK_EVENTS_INDEX_MAPPINGS,
  CLICK_EVENTS_INDEX_SETTINGS,
  SearchClickEventDocument,
} from '../types/click-event-document.type';

// 누름 저장은 검색 저장소가 먹통이어도 오래 붙들리면 안 된다 (기본값은 30초·재시도 3회).
const CLICK_REQUEST_OPTIONS = { requestTimeout: 2000, maxRetries: 0 } as const;

@Injectable()
export class SearchClickRepository implements OnModuleInit {
  private readonly logger = new Logger(SearchClickRepository.name);
  private initPromise: Promise<void> | null = null;

  constructor(private readonly openSearchService: OpenSearchService) {}

  async onModuleInit(): Promise<void> {
    // 인덱스 준비 실패로 부팅을 막지 않는다 (사유는 OpenSearchService.onModuleInit 참조).
    try {
      await this.ensureIndex();
    } catch (error) {
      this.logger.warn(
        `누름 기록 인덱스 준비 실패 — 요청에서 재시도한다: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  async record(doc: SearchClickEventDocument): Promise<void> {
    await this.ensureIndex();
    await this.openSearchService.getClient().index(
      {
        index: this.openSearchService.getClickEventsIndex(),
        body: doc,
        refresh: false,
      },
      CLICK_REQUEST_OPTIONS,
    );
  }

  // 거절된 promise 를 캐시하면 OpenSearch 가 돌아와도 영영 같은 거절이 돌아온다.
  private ensureIndex(): Promise<void> {
    if (!this.initPromise) {
      this.initPromise = this.initIndex().catch((error) => {
        this.initPromise = null;
        throw error;
      });
    }
    return this.initPromise;
  }

  private async initIndex(): Promise<void> {
    const client = this.openSearchService.getClient();
    const index = this.openSearchService.getClickEventsIndex();
    const existsResponse = await client.indices.exists({ index }, CLICK_REQUEST_OPTIONS);
    if (existsResponse.body) return;

    try {
      await client.indices.create(
        {
          index,
          body: { settings: CLICK_EVENTS_INDEX_SETTINGS, mappings: CLICK_EVENTS_INDEX_MAPPINGS },
        },
        CLICK_REQUEST_OPTIONS,
      );
      this.logger.log(`Created click events index: ${index}`);
    } catch (error) {
      if (error?.meta?.body?.error?.type !== 'resource_already_exists_exception') {
        throw error;
      }
    }
  }
}
