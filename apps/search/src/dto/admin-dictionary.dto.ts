import type { SearchDictionaryEntry } from '../db/schema';
import { Transform } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const DICTIONARY_KINDS = ['one_way', 'group'] as const;
export const DICTIONARY_STATUSES = ['candidate', 'active', 'rejected'] as const;

export class ListDictionaryQueryDto {
  @IsOptional()
  @IsIn(DICTIONARY_STATUSES)
  status?: (typeof DICTIONARY_STATUSES)[number];
}

/** 뜻 검증(길이·개수·자기 자신 풀기)은 cleanEntryInput 이 한다. */
export class UpsertDictionaryEntryDto {
  @IsIn(DICTIONARY_KINDS)
  kind: (typeof DICTIONARY_KINDS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(200)
  sourceTerm?: string;

  @IsArray()
  @ArrayMaxSize(10)
  @IsString({ each: true })
  @MaxLength(200, { each: true })
  terms: string[];

  @IsOptional()
  @IsString()
  @MaxLength(500)
  memo?: string | null;
}

export class DictionaryEntryDto {
  id: string;
  kind: (typeof DICTIONARY_KINDS)[number];
  sourceTerm: string | null;
  terms: string[];
  status: (typeof DICTIONARY_STATUSES)[number];
  origin: SearchDictionaryEntry['origin'];
  evidenceCount: number | null;
  memo: string | null;
  updatedAt: string;
}

export class PreviewDictionaryQueryDto {
  // ?terms=a 한 개만 와도 배열로 받는다.
  @Transform(({ value }) => (Array.isArray(value) ? value : [value]))
  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(7)
  @IsString({ each: true })
  @MaxLength(50, { each: true })
  terms: string[];
}

export class DictionaryPreviewRowDto {
  term: string;
  count: number;
  names: string[];
}
