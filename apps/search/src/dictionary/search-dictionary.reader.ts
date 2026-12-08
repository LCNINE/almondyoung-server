import { Injectable } from '@nestjs/common';
import { BadRequestError } from '@app/shared';
import { ProductIndexService } from '../product-index.service';
import type { SearchDictionaryEntry } from '../db/schema';
import { SearchDictionaryRepository } from './search-dictionary.repository';

@Injectable()
export class SearchDictionaryReader {
  constructor(
    private readonly repository: SearchDictionaryRepository,
    private readonly productIndex: ProductIndexService,
  ) {}

  list(status?: SearchDictionaryEntry['status']): Promise<SearchDictionaryEntry[]> {
    return this.repository.list(status);
  }

  /** 등록 전에 그 말 하나로 몇 건이 나오는지. 빈 칸은 걸러 낸다. */
  preview(terms: string[]): Promise<Array<{ term: string; count: number; names: string[] }>> {
    const searchable = terms.map((term) => term.trim()).filter(Boolean);
    if (searchable.length === 0) throw new BadRequestError('찾아 볼 말이 없습니다');
    return this.productIndex.previewTerms(searchable);
  }
}
