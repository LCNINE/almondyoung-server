import { Injectable, Logger } from '@nestjs/common';
import { SearchClickDto } from '../dto/search-click.dto';
import { SearchClickRepository } from './search-click.repository';

@Injectable()
export class SearchClickService {
  private readonly logger = new Logger(SearchClickService.name);

  constructor(private readonly repository: SearchClickRepository) {}

  /** 기록이 실패해도 검색·화면에 영향을 주지 않는다. */
  async record(dto: SearchClickDto): Promise<void> {
    try {
      await this.repository.record({
        search_id: dto.searchId,
        product_id: dto.productId,
        position: dto.position,
        section: dto.section,
        kind: dto.kind,
        clicked_at: new Date().toISOString(),
      });
    } catch (error) {
      this.logger.warn(`누름 기록 실패: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
}
