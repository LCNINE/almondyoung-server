import { Injectable } from '@nestjs/common';
import type { SearchDictionaryEntry } from '../db/schema';
import { SearchDictionaryRepository } from './search-dictionary.repository';

@Injectable()
export class SearchDictionaryReader {
  constructor(private readonly repository: SearchDictionaryRepository) {}

  list(status?: SearchDictionaryEntry['status']): Promise<SearchDictionaryEntry[]> {
    return this.repository.list(status);
  }
}
