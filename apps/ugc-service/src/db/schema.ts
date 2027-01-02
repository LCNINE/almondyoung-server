import {
  bigint,
  date,
  integer,
  pgEnum,
  pgTable,
  real,
  uuid,
  text,
  timestamp,
  jsonb,
  boolean,
  varchar,
  uniqueIndex,
  index,
  primaryKey,
  smallint,
  check,
  type AnyPgColumn,
} from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';
import type { TxFor } from '@app/db';
import type {
  BestSelectionStatus,
  ReviewRewardConditions,
  ReviewRewardGrantStatus,
  ReviewRewardKind,
  ReviewRewardLimits,
  ReviewRewardSkipReason,
  ReviewRewardSpec,
  ReviewRewardTrigger,
} from '../reviews/rewards/reward-rule.types';
import type { ReviewPermissionProvider } from '../review-permissions/types';
import { OWN_SOURCE_SYSTEM } from '../source-system';
import {
  SHOP_LISTING_AUTHOR_TYPES,
  SHOP_LISTING_MODERATION_DECIDERS,
  SHOP_LISTING_MODERATION_DECISIONS,
  SHOP_LISTING_STATUSES,
} from '../shop-listings/shop-listing.constants';
import type { PurchaseSatisfactionReason } from '../purchase-satisfaction/types';
import { ALMOND_TEMPLATE_STATUSES } from '../almond-template/constants/almond-template.constants';

const timestampColumns = {
  createdAt: timestamp('created_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
};

export const reviewRewardPolicyTypeEnum = pgEnum('review_reward_policy_type', ['TEXT', 'PHOTO']);

export const reviewStatusEnum = pgEnum('review_status', ['active', 'hidden']);

export const reviewRewardPolicies = pgTable(
  'review_reward_policies',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewType: reviewRewardPolicyTypeEnum('review_type').notNull(),
    rewardAmount: integer('reward_amount').notNull(),
    active: boolean('active').notNull().default(true),
    minContentLength: integer('min_content_length').notNull().default(10),
    minMediaCount: integer('min_media_count').notNull().default(0),
    description: text('description'),
    priority: integer('priority').notNull().default(0),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('review_reward_policies_type_active_unique')
      .on(table.reviewType)
      .where(sql`${table.active} = true`),
    index('review_reward_policies_active').on(table.active),
  ],
);

export const reviews = pgTable(
  'reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id'),

    productId: uuid('product_id').notNull(),

    rating: integer('rating').notNull(),
    content: text('content').notNull(),

    status: reviewStatusEnum('status').notNull().default('active'),

    sourceSystem: varchar('source_system', { length: 30 }).notNull().default(OWN_SOURCE_SYSTEM),

    /**
     * 이 리뷰를 쓸 «권한»으로 소비된 자격 행. 리뷰 모듈은 이 참조가 무슨 종류의 권한인지 모른다 —
     * `provider` 는 권한 행이 들고 있고, 통계는 여기서 조인해 읽는다.
     * 권한 행 없이 들어온 리뷰(이관분·구 데이터)가 있으므로 nullable 이다.
     */
    reviewPermissionId: uuid('review_permission_id').references((): AnyPgColumn => reviewEligibilities.id, {
      onDelete: 'set null',
    }),

    legacyAuthorName: varchar('legacy_author_name', { length: 100 }),
    legacyMemberId: varchar('legacy_member_id', { length: 100 }),
    legacySourceReviewId: integer('legacy_source_review_id'), // article_no
    legacySourceOrderId: varchar('legacy_source_order_id', { length: 50 }),
    legacyImportedAt: timestamp('legacy_imported_at'),
    legacyPayload: jsonb('legacy_payload'),

    /**
     * 관리자 수기 작성분의 입력자(user-service `users.id`). 회원 작성·이관분은 NULL.
     * FK 없음 — 사용자는 다른 서비스 소유다. 이 컬럼으로 조회하지 않아 인덱스도 없다.
     */
    createdByAdminUserId: uuid('created_by_admin_user_id'),

    deletedAt: timestamp('deleted_at'),

    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('reviews_legacy_source_unique').on(table.sourceSystem, table.legacySourceReviewId),
    index('reviews_product_id').on(table.productId),
    index('reviews_active_product_rating')
      .on(table.productId, table.rating)
      .where(sql`${table.status} = 'active' AND ${table.deletedAt} IS NULL`),
    index('reviews_active_rating')
      .on(table.rating)
      .where(sql`${table.status} = 'active' AND ${table.deletedAt} IS NULL`),
    index('reviews_user_id').on(table.userId),
    index('reviews_created_at').on(table.createdAt),
    /**
     * 「자격 하나로 리뷰 하나」를 DB 로 못 박는다. 앱의 조건부 UPDATE 가 이미 막지만,
     * 다른 경로(스크립트·수동 투입)로도 뚫리지 않게 두는 마지막 관문이다.
     * 권한 행 없이 들어온 이관·구 데이터가 다수라 NULL 은 제외하는 부분 인덱스다.
     */
    uniqueIndex('reviews_review_permission_unique')
      .on(table.reviewPermissionId)
      .where(sql`${table.reviewPermissionId} is not null`),
  ],
);

export const reviewMedia = pgTable(
  'review_media',
  {
    reviewId: uuid('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    order: integer('order').notNull(),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('review_media_review_order_unique').on(table.reviewId, table.order),
    primaryKey({ columns: [table.reviewId, table.fileId], name: 'review_media_pkey' }),
    index('review_media_review_id').on(table.reviewId),
    index('review_media_file_id').on(table.fileId),
  ],
);

export const reactions = pgTable(
  'reactions',
  {
    targetType: varchar('target_type', { length: 20 }).notNull(), // 'review', 'question', 'answer'
    targetId: uuid('target_id').notNull(),
    userId: uuid('user_id').notNull(),
    reactionType: varchar('reaction_type', { length: 20 }).notNull(), // 'helpful', 'like', 'dislike'
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.targetType, table.targetId, table.userId, table.reactionType],
      name: 'reactions_pkey',
    }),
    index('reactions_target').on(table.targetType, table.targetId),
    index('reactions_user').on(table.userId),
  ],
);

export const reviewComments = pgTable(
  'review_comments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    adminUserId: uuid('admin_user_id').notNull(),
    content: text('content').notNull(),
    ...timestampColumns,
  },
  (table) => [uniqueIndex('review_comments_review_id_unique').on(table.reviewId)],
);

export const questionStatusEnum = pgEnum('question_status', ['active', 'answered']);

export const questionCategoryEnum = pgEnum('question_category', [
  'product',
  'delivery',
  'order',
  'exchange',
  'account',
  'etc',
]);

export const questions = pgTable(
  'questions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    nickname: varchar('nickname', { length: 30 }).notNull(),
    productId: uuid('product_id'), // optional: 상품 문의일 때만
    category: questionCategoryEnum('category'), // optional: 1:1 문의일 때 사용
    subCategory: varchar('sub_category', { length: 50 }), // optional: 1:1 문의일 때 사용
    orderId: varchar('order_id', { length: 255 }), // optional: 1:1 문의에서 고객이 고른 Medusa 주문
    orderDisplayId: integer('order_display_id'),
    orderLineItemIds: text('order_line_item_ids').array().notNull().default([]),
    title: varchar('title', { length: 200 }).notNull(),
    content: text('content').notNull(),
    isSecret: boolean('is_secret').notNull().default(false),
    status: questionStatusEnum('status').notNull().default('active'),
    deletedAt: timestamp('deleted_at'),
    ...timestampColumns,
  },
  (table) => [
    index('questions_product_id').on(table.productId),
    index('questions_user_id').on(table.userId),
    index('questions_created_at').on(table.createdAt),
    index('questions_status').on(table.status),
    index('questions_category').on(table.category),
    index('questions_order_id').on(table.orderId),
  ],
);

export const questionMedia = pgTable(
  'question_media',
  {
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    order: integer('order').notNull(),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('question_media_question_order_unique').on(table.questionId, table.order),
    primaryKey({ columns: [table.questionId, table.fileId], name: 'question_media_pkey' }),
    index('question_media_question_id').on(table.questionId),
  ],
);

export const answers = pgTable(
  'answers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    questionId: uuid('question_id')
      .notNull()
      .references(() => questions.id, { onDelete: 'cascade' }),
    adminUserId: uuid('admin_user_id').notNull(),
    content: text('content').notNull(),
    ...timestampColumns,
  },
  (table) => [uniqueIndex('answers_question_id_unique').on(table.questionId)],
);

export const answerRevisions = pgTable(
  'answer_revisions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    answerId: uuid('answer_id')
      .notNull()
      .references(() => answers.id, { onDelete: 'cascade' }),
    adminUserId: uuid('admin_user_id').notNull(),
    content: text('content').notNull(),
    writtenAt: timestamp('written_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('answer_revisions_answer_id_idx').on(table.answerId)],
);

export const reviewEligibilities = pgTable(
  'review_eligibilities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    productId: varchar('product_id', { length: 255 }).notNull(),
    orderId: varchar('order_id', { length: 255 }).notNull(),

    /**
     * 이 권한을 «어떻게 얻었는가». pgEnum 이 아니라 varchar 인 것은 발급 경로가 늘어나는 축이라
     * 값을 더할 때마다 `ALTER TYPE` 마이그레이션을 붙이지 않기 위해서다 — 값 검증은 TS 유니온이 한다.
     */
    provider: varchar('provider', { length: 20 }).notNull().default('order').$type<ReviewPermissionProvider>(),

    /** 대량 투입분을 배치 단위로 되돌리기 위한 식별자. 주문 발급분에는 없다. */
    batchId: varchar('batch_id', { length: 64 }),

    /** 「어떤 근거로 줬는가」 — 주문 외 경로의 감사 기록이다. */
    grantedReason: varchar('granted_reason', { length: 255 }),

    /**
     * 주문 라인. 주문에서 나온 권한만 갖는다 — 운영자가 직접 준 권한에는 주문 라인이 없다.
     * 그래서 UNIQUE 도 「라인이 있는 행」에만 걸리는 부분 인덱스다(아래).
     */
    orderLineId: varchar('order_line_id', { length: 255 }),

    /**
     * 주문 라인 결제금액(원). 정률 보상 정책의 모수다.
     * 이 컬럼이 생기기 전 주문과, 금액을 못 넘겨받은 경로는 null 로 남는다 —
     * null 을 0 으로 뭉개면 정률 정책이 조용히 0원을 지급하므로 판정에서 분리한다.
     */
    orderLineAmount: integer('order_line_amount'),

    eligibleAt: timestamp('eligible_at').notNull().defaultNow(),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    consumedByReviewId: uuid('consumed_by_review_id').references(() => reviews.id, {
      onDelete: 'set null',
    }),

    /**
     * 주문 취소로 자격이 무효화된 시각. 만료(`expires_at`)를 앞당기는 방식은
     * `POST /reviews` 가 만료를 보지 않아 구멍이 남으므로 별도 컬럼으로 둔다.
     */
    revokedAt: timestamp('revoked_at'),
    revokeReason: varchar('revoke_reason', { length: 40 }),

    sourceSystem: varchar('source_system', { length: 30 }).notNull().default(OWN_SOURCE_SYSTEM),
    sourceEventId: varchar('source_event_id', { length: 255 }),

    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('review_eligibilities_source_unique').on(table.sourceSystem, table.sourceEventId),
    uniqueIndex('review_eligibilities_order_line_unique')
      .on(table.orderLineId)
      .where(sql`${table.orderLineId} is not null`),
    index('review_eligibilities_user_product').on(table.userId, table.productId),
    index('review_eligibilities_order_id').on(table.orderId),
    index('review_eligibilities_consumed_at').on(table.consumedAt),
    index('review_eligibilities_expires_at').on(table.expiresAt),
  ],
);

export const reviewRewardTriggerEnum = pgEnum('review_reward_trigger', ['ON_REVIEW_CREATED', 'WEEKLY_BEST']);

export const reviewRewardKindEnum = pgEnum('review_reward_kind', ['NONE', 'POINT_FIXED', 'POINT_RATE', 'BADGE']);

export const reviewRewardGrantStatusEnum = pgEnum('review_reward_grant_status', ['GRANTED', 'SKIPPED', 'REVOKED']);

export const reviewBestSelectionStatusEnum = pgEnum('review_best_selection_status', [
  'CANDIDATE',
  'CONFIRMED',
  'REJECTED',
]);

/**
 * 리뷰 보상 규칙. 활성 규칙이 한 건도 없으면 아무 보상도 나가지 않는다 —
 * active 의 기본값이 false 인 것은 그래서다.
 */
export const reviewRewardRules = pgTable(
  'review_reward_rules',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 100 }).notNull(),
    description: text('description'),
    trigger: reviewRewardTriggerEnum('trigger').notNull().$type<ReviewRewardTrigger>(),
    active: boolean('active').notNull().default(false),
    /** 큰 값이 먼저 평가된다 */
    priority: integer('priority').notNull().default(0),
    /** 이 규칙이 매칭되면 뒤 규칙을 보지 않는다. false 면 다음 규칙도 계속 평가 */
    stopOnMatch: boolean('stop_on_match').notNull().default(true),
    conditions: jsonb('conditions').$type<ReviewRewardConditions>().notNull(),
    reward: jsonb('reward').$type<ReviewRewardSpec>().notNull(),
    limits: jsonb('limits').$type<ReviewRewardLimits>().notNull(),
    startsAt: timestamp('starts_at'),
    endsAt: timestamp('ends_at'),
    createdBy: uuid('created_by'),
    updatedBy: uuid('updated_by'),
    ...timestampColumns,
  },
  (table) => [
    index('review_reward_rules_trigger_active').on(table.trigger, table.active),
    index('review_reward_rules_priority').on(table.priority),
  ],
);

/**
 * 지급 원장. 지급된 건뿐 아니라 「왜 안 나갔는지」(SKIPPED + skipReason)도 남긴다.
 * 한도 계산·회수·관리자 조회가 전부 이 표를 본다.
 */
export const reviewRewardGrants = pgTable(
  'review_reward_grants',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    ruleId: uuid('rule_id').references(() => reviewRewardRules.id, { onDelete: 'set null' }),
    trigger: reviewRewardTriggerEnum('trigger').notNull().$type<ReviewRewardTrigger>(),
    rewardKind: reviewRewardKindEnum('reward_kind').notNull().$type<ReviewRewardKind>(),
    /** 포인트 금액. 비금전·미지급이면 0 */
    amount: integer('amount').notNull().default(0),
    expiresAt: timestamp('expires_at'),
    status: reviewRewardGrantStatusEnum('status').notNull().$type<ReviewRewardGrantStatus>(),
    skipReason: varchar('skip_reason', { length: 40 }).$type<ReviewRewardSkipReason>(),
    selectionId: uuid('selection_id'),
    revokedAt: timestamp('revoked_at'),
    revokeReason: varchar('revoke_reason', { length: 40 }),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('review_reward_grants_review_trigger_unique').on(table.reviewId, table.trigger),
    index('review_reward_grants_user_created').on(table.userId, table.createdAt),
    index('review_reward_grants_status_created').on(table.status, table.createdAt),
    index('review_reward_grants_rule').on(table.ruleId),
  ],
);

/**
 * 주간 베스트 리뷰 선정. 자동 집계가 후보(CANDIDATE)를 만들고,
 * 관리자가 확정(CONFIRMED)해야 지급·뱃지가 나간다 — 추천수 조작을 사람이 거른다.
 */
export const reviewBestSelections = pgTable(
  'review_best_selections',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    periodStart: timestamp('period_start').notNull(),
    periodEnd: timestamp('period_end').notNull(),
    reviewId: uuid('review_id')
      .notNull()
      .references(() => reviews.id, { onDelete: 'cascade' }),
    userId: uuid('user_id').notNull(),
    ruleId: uuid('rule_id').references(() => reviewRewardRules.id, { onDelete: 'set null' }),
    rank: integer('rank').notNull(),
    helpfulCount: integer('helpful_count').notNull().default(0),
    status: reviewBestSelectionStatusEnum('status').notNull().default('CANDIDATE').$type<BestSelectionStatus>(),
    confirmedBy: uuid('confirmed_by'),
    confirmedAt: timestamp('confirmed_at'),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('review_best_selections_period_review_unique').on(table.periodStart, table.reviewId),
    index('review_best_selections_period').on(table.periodStart),
    index('review_best_selections_status').on(table.status),
    index('review_best_selections_review').on(table.reviewId),
  ],
);

// ===== SHOP LISTINGS (샵 매매) — core 에서 이전 (spec 2026-09-23) =====
export const shopListingStatusEnum = pgEnum('shop_listing_status', SHOP_LISTING_STATUSES);
export const shopListingAuthorTypeEnum = pgEnum('shop_listing_author_type', SHOP_LISTING_AUTHOR_TYPES);
export const shopListingModerationDeciderEnum = pgEnum(
  'shop_listing_moderation_decider',
  SHOP_LISTING_MODERATION_DECIDERS,
);
export const shopListingModerationDecisionEnum = pgEnum(
  'shop_listing_moderation_decision',
  SHOP_LISTING_MODERATION_DECISIONS,
);

export const shopListings = pgTable(
  'shop_listings',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    slug: varchar('slug', { length: 120 }).notNull(),
    title: varchar('title', { length: 255 }).notNull(),
    /** 마크다운. 원시 HTML 은 렌더러가 이스케이프한다. */
    content: text('content').notNull(),
    region: varchar('region', { length: 20 }),
    businessType: varchar('business_type', { length: 20 }),
    dealType: varchar('deal_type', { length: 20 }),
    areaPyeong: integer('area_pyeong'),
    /** 원 단위. null 이면 「협의」. */
    deposit: bigint('deposit', { mode: 'number' }),
    monthlyRent: bigint('monthly_rent', { mode: 'number' }),
    keyMoney: bigint('key_money', { mode: 'number' }),
    /** 숫자만. 공개 응답에 넣지 않는다 — 로그인 라우트로만 나간다. */
    contactPhone: varchar('contact_phone', { length: 20 }),
    kakaoOpenChatUrl: varchar('kakao_open_chat_url', { length: 255 }),
    authorType: shopListingAuthorTypeEnum('author_type').notNull(),
    authorUserId: uuid('author_user_id'),
    status: shopListingStatusEnum('status').notNull(),
    rejectReason: text('reject_reason'),
    /** 가장 최근 pending 진입 시각. 검토 대기열 정렬 기준. */
    submittedAt: timestamp('submitted_at'),
    viewCount: integer('view_count').notNull().default(0),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at'),
    deletedBy: uuid('deleted_by'),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('shop_listings_slug_unique')
      .on(table.slug)
      .where(sql`${table.deletedAt} is null`),
    index('shop_listings_status').on(table.status),
    index('shop_listings_author_user_id').on(table.authorUserId),
    index('shop_listings_created_at').on(table.createdAt),
    index('shop_listings_deleted_at').on(table.deletedAt),
    index('shop_listings_region').on(table.region),
    index('shop_listings_business_type').on(table.businessType),
    index('shop_listings_deal_type').on(table.dealType),
  ],
);

/** review_media 와 같은 모양. order = 0 이 썸네일이다. */
export const shopListingImages = pgTable(
  'shop_listing_images',
  {
    listingId: uuid('listing_id')
      .notNull()
      .references(() => shopListings.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    order: integer('order').notNull(),
    ...timestampColumns,
  },
  (table) => [
    primaryKey({ columns: [table.listingId, table.fileId], name: 'shop_listing_images_pkey' }),
    uniqueIndex('shop_listing_images_listing_order_unique').on(table.listingId, table.order),
    index('shop_listing_images_file_id').on(table.fileId),
  ],
);

/** 판정 이력. 추가만 한다. Jev 임계값을 재는 정답셋이 된다. */
export const shopListingModerations = pgTable(
  'shop_listing_moderations',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => shopListings.id, { onDelete: 'cascade' }),
    decidedBy: shopListingModerationDeciderEnum('decided_by').notNull(),
    decision: shopListingModerationDecisionEnum('decision').notNull(),
    label: varchar('label', { length: 40 }),
    confidence: real('confidence'),
    reason: text('reason'),
    actorUserId: uuid('actor_user_id'),
    titleSnapshot: varchar('title_snapshot', { length: 255 }).notNull(),
    contentSnapshot: text('content_snapshot').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('shop_listing_moderations_listing_created').on(table.listingId, table.createdAt)],
);

export const shopListingViews = pgTable(
  'shop_listing_views',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    listingId: uuid('listing_id')
      .notNull()
      .references(() => shopListings.id, { onDelete: 'cascade' }),
    /** 방문자 IP + 매물 id 해시. 원본 IP 는 저장하지 않는다. */
    visitorHash: varchar('visitor_hash', { length: 64 }).notNull(),
    /** KST 날짜. 같은 방문자·같은 매물·같은 날은 1행만 남는다. */
    viewedOn: date('viewed_on').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('shop_listing_views_per_day_unique').on(table.listingId, table.visitorHash, table.viewedOn),
  ],
);

export const logoContestEntryStatusEnum = pgEnum('logo_contest_entry_status', ['active', 'hidden']);

/**
 * 로고 공모전 출품작. 공모전은 이번 한 번뿐이라 `contests` 테이블이 없다 —
 * 기간은 `LOGO_CONTEST_STARTS_AT`/`LOGO_CONTEST_ENDS_AT` 설정값이 들고 있다.
 *
 * `authorName` 은 출품 시점 스냅샷이다(`questions.nickname` 과 같은 결). 공개 응답에는
 * 출품작 id 로 만든 닉네임이 나가고, 원본은 어드민만 본다.
 */
export const logoContestEntries = pgTable(
  'logo_contest_entries',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    authorName: varchar('author_name', { length: 100 }).notNull(),
    title: varchar('title', { length: 30 }).notNull(),
    description: varchar('description', { length: 500 }),
    status: logoContestEntryStatusEnum('status').notNull().default('active'),
    isWinner: boolean('is_winner').notNull().default(false),
    agreedAt: timestamp('agreed_at').notNull(),
    deletedAt: timestamp('deleted_at'),
    ...timestampColumns,
  },
  (table) => [
    // 1계정 1출품. 삭제하면 다시 낼 수 있다 — 수정이 없는 대신 삭제 후 재출품이 유일한 정정 수단이다.
    uniqueIndex('logo_contest_entries_user_unique')
      .on(table.userId)
      .where(sql`${table.deletedAt} is null`),
    uniqueIndex('logo_contest_entries_winner_unique')
      .on(table.isWinner)
      .where(sql`${table.isWinner} = true`),
    index('logo_contest_entries_visible_created')
      .on(table.createdAt)
      .where(sql`${table.status} = 'active' AND ${table.deletedAt} IS NULL`),
  ],
);

export const logoContestEntryMedia = pgTable(
  'logo_contest_entry_media',
  {
    entryId: uuid('entry_id')
      .notNull()
      .references(() => logoContestEntries.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    order: integer('order').notNull(),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('logo_contest_entry_media_order_unique').on(table.entryId, table.order),
    primaryKey({ columns: [table.entryId, table.fileId], name: 'logo_contest_entry_media_pkey' }),
    index('logo_contest_entry_media_entry_id').on(table.entryId),
  ],
);

/**
 * 1계정 1표, 취소·변경 없음. 작품이 삭제·숨김되면 그 작품의 표를 지워
 * 투표자가 다시 투표할 수 있게 한다 — 그래서 unique 는 `userId` 하나다.
 */
export const logoContestVotes = pgTable(
  'logo_contest_votes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    entryId: uuid('entry_id')
      .notNull()
      .references(() => logoContestEntries.id, { onDelete: 'cascade' }),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [
    uniqueIndex('logo_contest_votes_user_unique').on(table.userId),
    index('logo_contest_votes_entry').on(table.entryId),
  ],
);

export interface AlmondTemplatePrintCheck {
  issues: string[];
  warnings: string[];
  checkedAt: string;
}

export const almondTemplateStatusEnum = pgEnum('almond_template_status', ALMOND_TEMPLATE_STATUSES);

export const almondTemplates = pgTable(
  'almond_templates',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    productId: varchar('product_id', { length: 36 }).notNull(),
    widthMm: integer('width_mm').notNull(),
    heightMm: integer('height_mm').notNull(),
    title: varchar('title', { length: 80 }).notNull(),
    industry: varchar('industry', { length: 40 }),
    purpose: varchar('purpose', { length: 40 }),
    colors: jsonb('colors').$type<string[]>().notNull(),
    design: jsonb('design').$type<Record<string, unknown>>().notNull(),
    thumbnailSvg: text('thumbnail_svg').notNull(),
    // 디자이너 편집기가 저장할 때 계산한 인쇄 전 확인. 글자 크기는 브라우저 글꼴로 재야 해서 서버가 다시 계산하지 않는다.
    // 검사 없이 디자인이 바뀌면 비운다
    printCheck: jsonb('print_check').$type<AlmondTemplatePrintCheck>(),
    status: almondTemplateStatusEnum('status').notNull().default('draft'),
    createdBy: uuid('created_by').notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at'),
    deletedBy: uuid('deleted_by'),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('almond_templates_product_size_title_unique')
      .on(table.productId, table.widthMm, table.heightMm, table.title)
      .where(sql`${table.deletedAt} is null`),
    index('almond_templates_status_updated').on(table.status, table.updatedAt),
  ],
);

export const almondDesigns = pgTable(
  'almond_designs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    productId: varchar('product_id', { length: 36 }).notNull(),
    widthMm: integer('width_mm').notNull(),
    heightMm: integer('height_mm').notNull(),
    templateId: uuid('template_id'),
    design: jsonb('design').$type<Record<string, unknown>>().notNull(),
    frontSvg: text('front_svg').notNull(),
    backSvg: text('back_svg'),
    printFiles: jsonb('print_files').$type<Record<string, string>>().notNull().default({}),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => [index('almond_designs_user_created').on(table.userId, table.createdAt)],
);

export const almondSavedDesigns = pgTable(
  'almond_saved_designs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id').notNull(),
    productId: varchar('product_id', { length: 36 }).notNull(),
    widthMm: integer('width_mm').notNull(),
    heightMm: integer('height_mm').notNull(),
    title: varchar('title', { length: 80 }).notNull(),
    design: jsonb('design').$type<Record<string, unknown>>().notNull(),
    thumbnailSvg: text('thumbnail_svg').notNull(),
    ...timestampColumns,
  },
  (table) => [index('almond_saved_designs_user_updated').on(table.userId, table.updatedAt)],
);

// 시안 디자이너가 올린 글꼴. 화면·인쇄의 글꼴 이름은 fileId 에서 나온다(almondFontFamily)
export const almondFonts = pgTable(
  'almond_fonts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 60 }).notNull(),
    fileId: uuid('file_id').notNull(),
    format: varchar('format', { length: 8 }).notNull(),
    createdBy: uuid('created_by').notNull(),
    licenseConfirmedAt: timestamp('license_confirmed_at').notNull(),
    deletedAt: timestamp('deleted_at'),
    deletedBy: uuid('deleted_by'),
    ...timestampColumns,
  },
  (table) => [
    uniqueIndex('almond_fonts_file_unique').on(table.fileId),
    // 띄어쓰기·대소문자만 다른 이름도 같은 글꼴이다. 동시에 올려도 하나만 들어가게 DB 가 막는다
    uniqueIndex('almond_fonts_active_name_unique')
      .on(sql`lower(regexp_replace(${table.name}, '\\s', '', 'g'))`)
      .where(sql`${table.deletedAt} is null`),
  ],
);

export const almondTemplateCategories = pgTable(
  'almond_template_categories',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    name: varchar('name', { length: 40 }).notNull(),
    description: varchar('description', { length: 80 }),
    imageFileId: uuid('image_file_id').notNull(),
    kind: varchar('kind', { length: 20 }).notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    isVisible: boolean('is_visible').notNull().default(true),
    createdBy: uuid('created_by').notNull(),
    updatedBy: uuid('updated_by'),
    deletedAt: timestamp('deleted_at'),
    deletedBy: uuid('deleted_by'),
    ...timestampColumns,
  },
  (table) => [index('almond_template_categories_sort').on(table.sortOrder)],
);

export const purchaseSatisfactions = pgTable(
  'purchase_satisfactions',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    orderId: varchar('order_id', { length: 255 }).notNull(),
    orderDisplayId: integer('order_display_id').notNull(),
    userId: uuid('user_id').notNull(),
    rating: smallint('rating').notNull(),
    reasons: varchar('reasons', { length: 32 })
      .array()
      .$type<PurchaseSatisfactionReason[]>()
      .notNull()
      .default(sql`'{}'::varchar[]`),
    memo: varchar('memo', { length: 300 }),
    checkedAt: timestamp('checked_at'),
    checkedBy: uuid('checked_by'),
    ...timestampColumns,
  },
  (t) => [
    check('ck_purchase_satisfactions_rating', sql`${t.rating} BETWEEN 1 AND 5`),
    uniqueIndex('purchase_satisfactions_order_id_unique').on(t.orderId),
    index('purchase_satisfactions_updated_at').on(t.updatedAt),
    index('purchase_satisfactions_rating_checked').on(t.rating, t.checkedAt),
  ],
);

/**
 * 개인정보 유출 피해제보. 로그인 없이도 받으므로 `user_id` 는 비어 있을 수 있고 FK 가 없다.
 * 같은 번호의 여러 제보를 막지 않는다 — 나중에 피해가 생겨 다시 내는 경우가 있다.
 */
export const privacyIncidentReports = pgTable(
  'privacy_incident_reports',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    userId: uuid('user_id'),
    name: varchar('name', { length: 50 }).notNull(),
    // 숫자만(01012345678). 번호별 묶음·횟수 제한의 기준이다.
    phoneNumber: varchar('phone_number', { length: 20 }).notNull(),
    damageDescription: text('damage_description'),
    consentedAt: timestamp('consented_at').notNull(),
    ...timestampColumns,
  },
  (t) => [
    index('privacy_incident_reports_phone_number').on(t.phoneNumber),
    index('privacy_incident_reports_created_at').on(t.createdAt),
  ],
);

export const privacyIncidentReportImages = pgTable(
  'privacy_incident_report_images',
  {
    id: uuid('id')
      .primaryKey()
      .$defaultFn(() => uuidv7()),
    reportId: uuid('report_id')
      .notNull()
      .references(() => privacyIncidentReports.id, { onDelete: 'cascade' }),
    fileId: uuid('file_id').notNull(),
    sortOrder: smallint('sort_order').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (t) => [
    uniqueIndex('privacy_incident_report_images_report_sort_unique').on(t.reportId, t.sortOrder),
    uniqueIndex('privacy_incident_report_images_file_id_unique').on(t.fileId),
  ],
);

export const ugcServiceSchema = {
  reviews,
  reviewMedia,
  reviewComments,
  reactions,
  reviewEligibilities,
  reviewRewardPolicies,
  reviewRewardRules,
  reviewRewardGrants,
  reviewBestSelections,
  questions,
  questionMedia,
  answers,
  shopListings,
  shopListingImages,
  shopListingModerations,
  shopListingViews,
  logoContestEntries,
  logoContestEntryMedia,
  logoContestVotes,
  almondTemplates,
  almondDesigns,
  almondSavedDesigns,
  almondFonts,
  purchaseSatisfactions,
  privacyIncidentReports,
  privacyIncidentReportImages,
} as const;

export type UgcServiceSchema = typeof ugcServiceSchema;

/**
 * 이 BC 의 트랜잭션 타입. 스키마 옆이 정본이다 — 모듈마다 다시 선언하면 서로를 import 하게 된다.
 */
export type UgcTx = TxFor<UgcServiceSchema>;
