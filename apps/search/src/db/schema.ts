import {
  index,
  integer,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { InferInsertModel, InferSelectModel } from 'drizzle-orm';

/**
 * 검색 키워드 운영 상태. 자동 분류(검색엔진/소싱)는 조회 시점에 계산하고,
 * 여기엔 사람이 지정한 처리 상태·담당·메모만 남는다 — 검색 이벤트가 아니라 운영 데이터라
 * OpenSearch 가 아닌 Postgres 에 둔다.
 */
export const keywordIssueStatusEnum = pgEnum('keyword_issue_status', [
  'new', // 신규 (미처리)
  'dev', // 개발팀 확인 필요 (검색엔진·노출 문제)
  'md', // MD팀 확인 필요 (소싱 부재)
  'in_progress', // 처리 중
  'resolved', // 해소
  'ignored', // 무시 (오타·무관 검색어 등)
]);

export const searchKeywordIssues = pgTable(
  'search_keyword_issues',
  {
    /** 정규화 키워드(trim·공백 정규화·소문자) — search_query_events.keyword_norm 과 같은 규칙 */
    keywordNorm: text('keyword_norm').primaryKey(),
    /** 표시용 원 키워드 (최초 기록 시점의 형태) */
    keyword: text('keyword').notNull(),
    status: keywordIssueStatusEnum('status').notNull().default('new'),
    /** user-service 관리자 계정 id */
    assigneeId: text('assignee_id'),
    /** 표시용 담당자 이름 (지정 시점 스냅샷) */
    assigneeName: text('assignee_name'),
    /** 자유 메모 — 예: "경이로운 = 브랜드명" */
    memo: text('memo'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [index('search_keyword_issues_status_idx').on(table.status)],
);

export type SearchKeywordIssue = InferSelectModel<typeof searchKeywordIssues>;
export type NewSearchKeywordIssue = InferInsertModel<typeof searchKeywordIssues>;

export const searchDictionaryKindEnum = pgEnum('search_dictionary_kind', [
  'one_way', // 손님 말 → 찾을 말
  'group', // 서로 같은 말 묶음
]);

export const searchDictionaryStatusEnum = pgEnum('search_dictionary_status', [
  'candidate',
  'active',
  'rejected',
]);

export const searchDictionaryOriginEnum = pgEnum('search_dictionary_origin', [
  'human',
  'log',
  'ai',
]);

/** 검색 사전 — status 가 active 인 행만 검색에 쓰인다 */
export const searchDictionaryEntries = pgTable(
  'search_dictionary_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    kind: searchDictionaryKindEnum('kind').notNull(),
    /** one_way 의 손님 말(입력한 그대로). group 은 null */
    sourceTerm: text('source_term'),
    /** sourceTerm 을 공백 제거·소문자로 만든 것. group 은 null */
    sourceNorm: text('source_norm'),
    /** one_way: 찾을 말들(1개 이상). group: 같은 말들(2개 이상) */
    terms: text('terms').array().notNull(),
    status: searchDictionaryStatusEnum('status').notNull(),
    origin: searchDictionaryOriginEnum('origin').notNull(),
    /** 로그에서 온 항목의 횟수 */
    evidenceCount: integer('evidence_count'),
    memo: text('memo'),
    /** user-service 관리자 계정 id. 마이그가 넣은 행은 null */
    createdBy: text('created_by'),
    updatedBy: text('updated_by'),
    createdAt: timestamp('created_at', { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('search_dictionary_entries_source_norm_uq')
      .on(table.sourceNorm)
      .where(sql`kind = 'one_way'`),
    index('search_dictionary_entries_status_idx').on(table.status),
  ],
);

export type SearchDictionaryEntry = InferSelectModel<typeof searchDictionaryEntries>;
export type NewSearchDictionaryEntry = InferInsertModel<typeof searchDictionaryEntries>;

// DbService 스키마 객체 — enum 은 DrizzleSchema 제약(테이블·릴레이션·뷰)에 안 들어간다.
export const searchDbSchema = { searchKeywordIssues, searchDictionaryEntries };
export type SearchDbSchema = typeof searchDbSchema;
