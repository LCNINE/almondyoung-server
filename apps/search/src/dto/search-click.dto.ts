import { IsIn, IsInt, IsString, Length, Matches, Max, Min } from 'class-validator';
import { SEARCH_ID_PATTERN } from '../behavior/search-identity';

export const SEARCH_CLICK_SECTIONS = ['main', 'pinned'] as const;
export const SEARCH_CLICK_KINDS = ['detail', 'wish', 'cart'] as const;

export class SearchClickDto {
  @Matches(SEARCH_ID_PATTERN)
  searchId!: string;

  @IsString()
  @Length(1, 64)
  productId!: string;

  /** 1부터 세는 전체 순번 */
  // 화면에 보인 1부터의 순번이다 — 자사 브랜드 고정 카드·멤버십 걸러내기 때문에 검색 순위와 다를 수 있다.
  @IsInt()
  @Min(1)
  @Max(10000)
  position!: number;

  @IsIn(SEARCH_CLICK_SECTIONS)
  section!: (typeof SEARCH_CLICK_SECTIONS)[number];

  @IsIn(SEARCH_CLICK_KINDS)
  kind!: (typeof SEARCH_CLICK_KINDS)[number];
}
