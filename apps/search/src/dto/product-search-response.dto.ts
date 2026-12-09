export class ProductSearchItemDto {
  productId: string;
  versionId: string;
  name: string;
  thumbnail: string | null;
  brand: string | null;
  minBasePrice: number | null;
  maxBasePrice: number | null;
  minMembershipPrice: number | null;
  maxMembershipPrice: number | null;
  categoryIds: string[];
  score: number | null;
}

export class ProductSearchPaginationDto {
  page: number;
  size: number;
  total: number;
  totalPages: number;
}

/** 결과를 어떤 말로 찾았나. original 은 입력한 그대로(사전으로 푼 것 포함). */
export type SearchResolution = 'original' | 'qwerty' | 'spell';

export class ProductSearchResponseDto {
  /** 확실한 결과만. 건수(pagination.total)와 모든 정렬이 이 목록 기준이다. */
  items: ProductSearchItemDto[];
  pagination: ProductSearchPaginationDto;
  // 고쳐서 찾았을 때의 그 말 ("tpwp" → "세제", "테잎" → "테이프"). 있으면 프론트가 교정 안내 줄을 그린다.
  correctedQuery?: string;
  resolution?: SearchResolution;
  relatedKeywords?: string[];
  // 0건 통계에 남길 값. 입력한 말·영타 변환·사전으로 찾았으면 그 건수, 오타 교정(추측)으로 찾았으면 0 —
  // 0건 리포트(소싱 후보)가 "우리가 이 말로 못 찾는 검색어" 를 놓치지 않게 하는 값이다.
  keywordMatchCount?: number;
  // 오타 교정으로 찾았을 때 고친 말의 건수.
  correctedMatchCount?: number;
  // 이 검색을 가리키는 값 — 방문 값과 검색어로 계산한다. 방문 값이 없거나 검색어가 없으면 없다.
  searchId?: string;
  // 결과를 찾은 말이 사전으로 풀리는 말이었나. 검색어가 없으면 없다.
  dictionaryApplied?: boolean;
}
