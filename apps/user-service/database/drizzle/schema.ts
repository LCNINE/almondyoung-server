// apps/user-service/src/database/schema.ts

import { relations, sql } from 'drizzle-orm';
import type { TxFor } from '@app/db';
import { attendanceTables } from './attendance.schema';
export * from './attendance.schema';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgEnum,
  pgTable,
  primaryKey,
  serial,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

/*───────────────────────────
 * ENUM DECLARATIONS
 *──────────────────────────*/
export const tokenTypeEnum = pgEnum('token_type', ['access', 'refresh', 'verification']);

export const providerTypeEnum = pgEnum('provider_type', ['kakao', 'google', 'naver']);

export const shopTypeEnum = pgEnum('shop_type', ['solo', 'small', 'large']);

export const statusEnum = pgEnum('status', [
  'under_review', // 검토중
  'approved', // 승인됨
  'rejected', // 거절됨
]);

export const phoneVerificationPurposeEnum = pgEnum('phone_verification_purpose', [
  'phone_verify',
  'pin_reset',
  'password_change',
]);

// 이메일 코드(OTP) 인증 용도 — 문자 대신 이메일로 6자리 코드 받기
export const emailVerificationPurposeEnum = pgEnum('email_verification_purpose', ['phone_verify', 'password_change']);

export const oauthCodeChallengeMethodEnum = pgEnum('oauth_code_challenge_method', ['S256']);

// confidential: server-side RP (client_secret + PKCE), public: SPA/모바일 (PKCE only, RFC 8252).
export const oauthClientTypeEnum = pgEnum('oauth_client_type', ['confidential', 'public']);

// 준비 → 활성 ↔ 정지. 준비·정지 테넌트에는 토큰이 나가지 않는다.
export const tenantStatusEnum = pgEnum('tenant_status', ['preparing', 'active', 'suspended']);

/*───────────────────────────
 * HELPER COLUMNS
 *──────────────────────────*/
const timestampColumns = {
  createdAt: timestamp('created_at')
    .default(sql`now()`)
    .notNull(),
  updatedAt: timestamp('updated_at')
    .default(sql`now()`)
    .notNull(),
};

/*───────────────────────────
 * USER TABLES
 *──────────────────────────*/

/**
 *  유저 동의 항목 테이블
 */
export const userConsents = pgTable('user_consents', {
  id: serial('id').primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  // 필수 동의 항목들
  isOver14: boolean('is_over_14').notNull().default(false), // 만 14세 이상
  termsOfService: boolean('terms_of_service').notNull().default(false), // 서비스 이용약관 동의
  electronicTransaction: boolean('electronic_transaction').notNull().default(false), // 전자금융거래 이용약관 동의
  privacyPolicy: boolean('privacy_policy').notNull().default(false), // 개인정보 수집 및 이용 동의
  thirdPartySharing: boolean('third_party_sharing').notNull().default(false), // 개인정보 제3자 제공 동의
  marketingConsent: boolean('marketing_consent').notNull().default(false), // 마케팅 동의
  marketingConsentWithdrawnAt: timestamp('marketing_consent_withdrawn_at'), // 마케팅 동의 철회 시각
  marketingConsentWithdrawnVia: varchar('marketing_consent_withdrawn_via', { length: 32 }), // 철회 경로 (sms-reply 등)
  consentedAt: timestamp('consented_at').defaultNow().notNull(),
  updatedAt: timestamp('updated_at').defaultNow().notNull(),
});

/***
 * user schema
 */
export const users = pgTable(
  'users',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    loginId: varchar('login_id', { length: 30 }).notNull(),
    username: varchar('username', { length: 30 }).notNull(),
    nickname: varchar('nickname', { length: 30 }).notNull(),
    email: varchar('email', { length: 60 }).notNull(),
    password: varchar('password', { length: 255 }),
    isEmailVerified: boolean('is_email_verified').notNull().default(false),
    mustChangePassword: boolean('must_change_password').notNull().default(false),
    lastActivityAt: timestamp('last_activity_at')
      .default(sql`now()`)
      .notNull(),
    // 탈퇴(본인 요청) 시각. 휴면과 구분한다 — 두 상태를 한 컬럼으로 다루면 관리자 화면도
    // 로그인 안내 문구도 둘을 구별할 수 없다.
    deletedAt: timestamp('deleted_at'),
    // 장기 미접속 휴면 전환 시각. 되살릴 수 있는 상태라 탈퇴와 성격이 다르다.
    dormantAt: timestamp('dormant_at'),
    // 플랫폼 운영자 — 테넌트 역할이 아니라 계정에 붙는 성질이다. 로그인할 수 있는 운영자가 최소 1명 남아야 한다.
    isPlatformOperator: boolean('is_platform_operator').notNull().default(false),
    // 계정의 테넌트 — 계정은 한 테넌트의 것이고 만든 뒤 바뀌지 않는다(ADR-0056). DB 기본값은 없다(기본 테넌트 없음):
    // 계정을 만드는 곳이 정한다. 로그인 아이디·이메일은 이 테넌트 안에서만 unique 다.
    tenantId: varchar('tenant_id', { length: 64 })
      .references(() => tenants.id)
      .notNull(),
    ...timestampColumns,
  },
  (table) => ({
    tenantLoginIdUnique: unique('users_tenant_id_login_id_unique').on(table.tenantId, table.loginId),
    tenantEmailUnique: unique('users_tenant_id_email_unique').on(table.tenantId, table.email),
    // 계정에 딸린 행(소셜 신원·사업자 등록)이 (user_id, tenant_id) 로 이 계정을 가리켜, 그 행의 테넌트 = 계정의 테넌트를 DB 가 지킨다.
    idTenantUnique: unique('users_id_tenant_id_unique').on(table.id, table.tenantId),
  }),
);

/***
 * tenant schema — 테넌트 행·도메인. 계정은 한 테넌트의 것이다(`users.tenant_id`, ADR-0056) — 소속 표는 없다.
 */
// id 는 테넌트 목록(TENANT_LIST)·토큰 tenant·이벤트 봉투와 같은 문자열이다.
export const tenants = pgTable('tenants', {
  id: varchar('id', { length: 64 }).primaryKey(),
  slug: varchar('slug', { length: 64 }).notNull().unique(),
  status: tenantStatusEnum('status').notNull().default('preparing'),
  displayName: varchar('display_name', { length: 100 }).notNull(),
  logoUrl: text('logo_url'),
  ...timestampColumns,
});

export const TENANT_DOMAIN_APPS = ['admin-web', 'auth-web'] as const;
export type TenantDomainApp = (typeof TENANT_DOMAIN_APPS)[number];

// 테넌트 도메인 — 웹 직원 앱의 주소가 테넌트를 정한다. 한 주소는 한 테넌트에만 속한다.
export const tenantDomains = pgTable(
  'tenant_domains',
  {
    // URL 의 host(포트 포함, 소문자).
    host: varchar('host', { length: 255 }).primaryKey(),
    tenantId: varchar('tenant_id', { length: 64 })
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    // 이 주소가 어느 앱의 주소인가('admin-web' | 'auth-web') — admin-web 테넌트 셸이 로그인을 그 테넌트의 auth-web 주소로 보낸다.
    app: varchar('app', { length: 16 }).$type<TenantDomainApp>().notNull(),
    createdAt: timestamp('created_at')
      .default(sql`now()`)
      .notNull(),
  },
  (table) => ({
    tenantIdx: index('tenant_domains_tenant_id_idx').on(table.tenantId),
  }),
);

// 역할 정의 테이블
export const roles = pgTable('roles', {
  roleId: uuid('role_id').primaryKey().defaultRandom(),
  name: varchar('name', { length: 100 }).notNull().unique(),
  description: text('description'),
  // 화면 표시 이름. 비어 있으면 name 을 그대로 보여준다.
  displayName: varchar('display_name', { length: 100 }),
  // 동시 편집 감지. 역할의 표시 정보·권한이 바뀔 때마다 오른다(사람↔역할 부여는 올리지 않는다).
  version: integer('version').notNull().default(1),
  // 이 역할로 로그인했을 때 처음 보낼 관리자 화면. 비어 있으면 권한으로 갈 수 있는 첫 메뉴.
  landingPath: varchar('landing_path', { length: 200 }),
  ...timestampColumns,
});

// 권한 목록의 DB 반영. 원본은 코드(@app/authorization PERMISSION_CATALOG)이고,
// 부팅 동기화가 새 키만 넣고 사라진 키엔 deprecated_at 만 찍는다(지우지 않는다).
export const iamPermissions = pgTable('iam_permissions', {
  key: varchar('key', { length: 100 }).primaryKey(),
  domain: varchar('domain', { length: 50 }).notNull(),
  label: varchar('label', { length: 100 }).notNull(),
  description: text('description').notNull(),
  dangerous: boolean('dangerous').notNull(),
  systemOnly: boolean('system_only').notNull(),
  registeredAt: timestamp('registered_at')
    .default(sql`now()`)
    .notNull(),
  deprecatedAt: timestamp('deprecated_at'),
});

// 역할↔권한 매핑의 원본. 코드는 이 표를 덮어쓰지 않는다.
export const iamRolePermissions = pgTable(
  'iam_role_permissions',
  {
    roleId: uuid('role_id')
      .references(() => roles.roleId, { onDelete: 'cascade' })
      .notNull(),
    permissionKey: varchar('permission_key', { length: 100 })
      .references(() => iamPermissions.key)
      .notNull(),
    // null 이면 시스템(초기 부여)
    grantedBy: uuid('granted_by'),
    grantedAt: timestamp('granted_at')
      .default(sql`now()`)
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.roleId, table.permissionKey] }),
  }),
);

// 카탈로그 첫 부여(grantOnFirstRegistration) 몫을 이미 준 (키, 역할). 회수돼도 남아 다시 주지 않는다(#1248).
// 역할은 id 로 잇는다 — 지우고 같은 이름으로 다시 만든 역할은 새 역할이라 다시 받는다.
export const iamInitialGrantDeliveries = pgTable(
  'iam_initial_grant_deliveries',
  {
    permissionKey: varchar('permission_key', { length: 100 })
      .references(() => iamPermissions.key)
      .notNull(),
    roleId: uuid('role_id')
      .references(() => roles.roleId, { onDelete: 'cascade' })
      .notNull(),
    deliveredAt: timestamp('delivered_at')
      .default(sql`now()`)
      .notNull(),
  },
  (table) => ({
    pk: primaryKey({ columns: [table.permissionKey, table.roleId] }),
  }),
);

// 역할·권한·부여 변경 이력. 변경과 같은 트랜잭션에서 쓴다(이력을 못 쓰면 변경도 없다).
// 대상이 지워져도 읽히도록 이름(target_label·actor_login_id)을 그 시점 값으로 남긴다.
export const iamAuditLogs = pgTable(
  'iam_audit_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // ms 정밀도 — 이력 페이지 커서가 JS 시각(ms)으로 오가므로 같은 값을 저장한다.
    occurredAt: timestamp('occurred_at', { precision: 3 })
      .default(sql`now()`)
      .notNull(),
    actorUserId: uuid('actor_user_id').notNull(),
    actorLoginId: varchar('actor_login_id', { length: 30 }),
    action: varchar('action', { length: 50 }).notNull(),
    targetType: varchar('target_type', { length: 20 }).notNull(),
    // 사람·역할은 uuid, 테넌트·OAuth 클라이언트는 문자열 id 라 문자열로 둔다.
    targetId: varchar('target_id', { length: 64 }).notNull(),
    targetLabel: varchar('target_label', { length: 100 }).notNull(),
    before: jsonb('before'),
    after: jsonb('after'),
    // 요청자 주소. 관리자 화면 프록시가 원래 주소를 넘기기 전까지는 비어 있다.
    ip: varchar('ip', { length: 45 }),
    userAgent: text('user_agent'),
    requestId: varchar('request_id', { length: 100 }),
    // 어느 테넌트에서 한 변경인가(역할 정의처럼 전역인 것은 요청자가 일한 테넌트). 이력은 지워진 테넌트보다 오래 남으므로 FK 를 걸지 않는다.
    tenantId: varchar('tenant_id', { length: 64 }),
  },
  (table) => ({
    occurredIdx: index('iam_audit_logs_occurred_at_idx').on(table.occurredAt),
    targetIdx: index('iam_audit_logs_target_idx').on(table.targetType, table.targetId, table.occurredAt),
    actorIdx: index('iam_audit_logs_actor_idx').on(table.actorUserId, table.occurredAt),
  }),
);

// 개인정보 접속기록 — 직원에게 개인정보 원문이 나간 응답마다 1행. 원문 값은 담지 않는다(대상 식별자·종류·건수만).
// 쓰기는 insert 뿐이고 보관 기간이 지난 행만 정리 크론이 지운다.
export const piiAccessLogs = pgTable(
  'pii_access_logs',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    // 보낸 쪽이 만든 id — 이벤트가 다시 와도 한 번만 남는다.
    eventId: uuid('event_id').notNull(),
    occurredAt: timestamp('occurred_at', { precision: 3 }).notNull(),
    actorUserId: uuid('actor_user_id').notNull(),
    actorLoginId: varchar('actor_login_id', { length: 30 }),
    // 관리자 화면 프록시가 넘긴 직원 단말 주소와, 서비스가 본 연결 주소를 따로 남긴다.
    claimedIp: varchar('claimed_ip', { length: 45 }),
    peerIp: varchar('peer_ip', { length: 45 }),
    forwardedFor: text('forwarded_for'),
    userAgent: text('user_agent'),
    requestId: varchar('request_id', { length: 100 }),
    sourceService: varchar('source_service', { length: 40 }).notNull(),
    method: varchar('method', { length: 10 }).notNull(),
    route: text('route').notNull(),
    action: varchar('action', { length: 10 }).notNull(),
    subjects: jsonb('subjects').notNull(),
    subjectCount: integer('subject_count').notNull(),
    kinds: text('kinds').array().notNull(),
    queryKeys: text('query_keys').array().notNull(),
    reason: text('reason'),
    // 열람이 일어난 테넌트(요청·이벤트 맥락, `PiiAccessCreator`). 접속기록은 테넌트가 지워져도 남아야 하므로 FK 를 걸지 않는다.
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),
    recordedAt: timestamp('recorded_at', { precision: 3 })
      .default(sql`now()`)
      .notNull(),
  },
  (table) => ({
    eventIdx: uniqueIndex('pii_access_logs_event_id_idx').on(table.eventId),
    occurredIdx: index('pii_access_logs_occurred_at_idx').on(table.occurredAt),
    actorIdx: index('pii_access_logs_actor_idx').on(table.actorUserId, table.occurredAt),
    subjectsIdx: index('pii_access_logs_subjects_idx').using('gin', sql`${table.subjects} jsonb_path_ops`),
  }),
);

// 접속기록 점검 기록 — 점검 주기는 내부 관리계획이 정하므로 기간을 자유롭게 적는다.
export const piiAccessReviews = pgTable(
  'pii_access_reviews',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    period: varchar('period', { length: 40 }).notNull(),
    rangeFrom: timestamp('range_from', { precision: 3 }).notNull(),
    rangeTo: timestamp('range_to', { precision: 3 }).notNull(),
    reviewedBy: uuid('reviewed_by').notNull(),
    reviewedByLoginId: varchar('reviewed_by_login_id', { length: 30 }),
    reviewedAt: timestamp('reviewed_at', { precision: 3 })
      .default(sql`now()`)
      .notNull(),
    note: text('note'),
  },
  (table) => ({
    reviewedIdx: index('pii_access_reviews_reviewed_at_idx').on(table.reviewedAt),
  }),
);

// 사용자-역할 할당 테이블
export const userRoleAssignments = pgTable(
  'user_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    roleId: uuid('role_id')
      .references(() => roles.roleId, { onDelete: 'cascade' })
      .notNull(),
    assignedAt: timestamp('assigned_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at'),
    // 어느 테넌트에서의 부여인가 — 계정의 테넌트다(ADR-0056, iam Manager 가 지킨다). 역할 정의는 전역이고 부여에만 테넌트가 있다.
    tenantId: varchar('tenant_id', { length: 64 })
      .references(() => tenants.id, { onDelete: 'cascade' })
      .notNull(),
    ...timestampColumns,
  },
  (table) => ({
    userRoleUniqueIdx: unique().on(table.userId, table.roleId),
  }),
);

export const tokens = pgTable(
  'tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    value: text('value').notNull(),
    type: tokenTypeEnum('type').notNull(),
    scopes: varchar('scopes', { length: 65535 }).notNull(),
    autoLogin: boolean('auto_login').default(false),
    issuedAt: timestamp('issued_at').defaultNow().notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    isRevoked: boolean('is_revoked').default(false),
    ...timestampColumns,
  },
  (table) => ({
    userTypeIdx: unique().on(table.userId, table.type),
  }),
);

export const cafe24Tokens = pgTable(
  'cafe24_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    mallId: varchar('mall_id', { length: 64 }).notNull(),
    accessToken: text('access_token').notNull(),
    refreshToken: text('refresh_token').notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    refreshTokenExpiresAt: timestamp('refresh_token_expires_at'),
    lastRefreshedAt: timestamp('last_refreshed_at'),
    lastError: text('last_error'),
    ...timestampColumns,
  },
  (table) => ({
    mallIdUniqueIdx: unique().on(table.mallId),
    expiresAtIdx: index('cafe24_tokens_expires_at_idx').on(table.expiresAt),
  }),
);

export const cafe24Links = pgTable(
  'cafe24_links',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    mallId: varchar('mall_id', { length: 64 }).notNull(),
    cafe24MemberId: varchar('cafe24_member_id', { length: 128 }).notNull(),
    linkedAt: timestamp('linked_at').defaultNow().notNull(),
    unlinkedAt: timestamp('unlinked_at'),
    ...timestampColumns,
  },
  (table) => ({
    userMallIdx: uniqueIndex('cafe24_links_user_mall_active_idx')
      .on(table.userId, table.mallId)
      .where(sql`${table.unlinkedAt} IS NULL`),
    mallMemberIdx: uniqueIndex('cafe24_links_mall_member_active_idx')
      .on(table.mallId, table.cafe24MemberId)
      .where(sql`${table.unlinkedAt} IS NULL`),
  }),
);

export const cafe24Snapshots = pgTable(
  'cafe24_snapshots',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    linkId: uuid('link_id')
      .references(() => cafe24Links.id, { onDelete: 'cascade' })
      .notNull(),
    email: varchar('email', { length: 255 }),
    name: varchar('name', { length: 100 }),
    birthDate: timestamp('birth_date'),
    phoneNumber: varchar('phone_number', { length: 20 }),
    rawData: jsonb('raw_data').notNull(),
    fetchedAt: timestamp('fetched_at').defaultNow().notNull(),
    ...timestampColumns,
  },
  (table) => ({
    linkIdUniqueIdx: unique().on(table.linkId),
  }),
);

// User_profile
export const profiles = pgTable('profiles', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  phoneNumber: varchar('phone_number', { length: 20 }),
  address: jsonb('address'),
  birthDate: timestamp('birth_date'),
  profileImageUrl: varchar('profile_image_url', { length: 1024 }),
  interestCategoryKeys: text('interest_category_keys').array(),
  ...timestampColumns,
});

// 소셜 로그인 제공자별 사용자 식별 정보 테이블
export const userIdentities = pgTable(
  'user_identities',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    provider: providerTypeEnum('provider').notNull(),
    providerId: varchar('provider_id', { length: 255 }).notNull(),
    providerData: jsonb('provider_data'),
    // 신원이 붙은 계정의 테넌트(= users.tenant_id, 아래 FK 가 지킨다). 같은 소셜 계정이 테넌트마다 따로 가입할 수 있게 unique 가
    // 이 칸을 품는다(ADR-0056). 쓰는 문장이 계정에서 읽어 적는다(`accountTenantOf`).
    tenantId: varchar('tenant_id', { length: 64 })
      .references(() => tenants.id)
      .notNull(),
    ...timestampColumns,
  },
  (table) => ({
    // 각 사용자는 provider 당 하나의 identity만 가질 수 있음
    providerUserIdx: unique().on(table.userId, table.provider),
    // 한 테넌트 안에서 provider 쪽 id 는 한 계정에만 붙는다
    tenantProviderIdIdx: unique('user_identities_tenant_id_provider_provider_id_unique').on(
      table.tenantId,
      table.provider,
      table.providerId,
    ),
    accountTenantFk: foreignKey({
      name: 'user_identities_account_tenant_fk',
      columns: [table.userId, table.tenantId],
      foreignColumns: [users.id, users.tenantId],
    }).onDelete('cascade'),
  }),
);

/*───────────────────────────
 * SHOP TABLES
 *──────────────────────────*/

/***
 * shope schema
 */
export const shops = pgTable('shops', {
  id: uuid('id').defaultRandom().primaryKey(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  isOperating: boolean('is_operating'), // 현재 운영 중 여부
  yearsOperating: integer('years_operating'), // 운영 연수
  shopType: shopTypeEnum('shop_type'), // 매장 유형 (shopTypeEnum 정의된 값 중 하나)
  categories: jsonb('categories'), // 취급 카테고리 (JSON 배열 형태로 저장, 예: [미용재료, 화장품])
  targetCustomers: jsonb('target_customers'), // 주요 고객층 (JSON, 예: ["여성","남성","20대","30대","40대 이상"])
  openDays: jsonb('open_days'), // 영업 요일 정보 (JSON, 예: { mon: true, tue: false })
  remind_at: timestamp('remind_at'), // 리마인드 일시
  ...timestampColumns,
});

/***
 * wishlist (찜하기)
 */
export const wishlist = pgTable(
  'wishlist',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    productId: varchar('product_id', { length: 255 }).notNull(),
    ...timestampColumns,
  },
  (table) => ({
    userProductUniqueIdx: unique().on(table.userId, table.productId),
  }),
);

/***
 * 뷰티탑에 저장한 샵 — «내 샵» 하나와 관심 샵 목록. 기기를 바꿔도 남게 서버에 둔다.
 * 샵 id 는 뷰티탑 원천의 id 이고, 이름·지역은 목록을 원천 호출 없이 그리려고 함께 둔다.
 */
export const beautytopSavedShops = pgTable(
  'beautytop_saved_shops',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    role: varchar('role', { length: 16 }).notNull(), // 'MY_SHOP' | 'WATCH'
    shopKind: varchar('shop_kind', { length: 16 }).notNull(), // 'SHOP' | 'PERSON'
    shopId: integer('shop_id').notNull(),
    name: varchar('name', { length: 200 }).notNull(),
    sido: varchar('sido', { length: 40 }),
    gugun: varchar('gugun', { length: 40 }),
    category: varchar('category', { length: 40 }),
    ...timestampColumns,
  },
  (table) => ({
    userRoleShopUnique: unique('uq_beautytop_saved_user_role_shop').on(
      table.userId,
      table.role,
      table.shopKind,
      table.shopId,
    ),
    oneMyShopPerUser: uniqueIndex('uq_beautytop_saved_one_my_shop')
      .on(table.userId)
      .where(sql`${table.role} = 'MY_SHOP'`),
  }),
);

export const beautytopGrowthNotes = pgTable(
  'beautytop_growth_notes',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    shopKind: varchar('shop_kind', { length: 16 }).notNull(),
    shopId: integer('shop_id').notNull(),
    action: varchar('action', { length: 32 }).notNull(),
    memo: varchar('memo', { length: 240 }).notNull().default(''),
    recordedOn: date('recorded_on')
      .notNull()
      .default(sql`(now() AT TIME ZONE 'Asia/Seoul')::date`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => ({
    dailyActionUnique: unique('uq_beautytop_growth_daily_action').on(
      table.userId,
      table.shopKind,
      table.shopId,
      table.recordedOn,
      table.action,
    ),
    shopHistoryIndex: index('idx_beautytop_growth_user_shop_created').on(
      table.userId,
      table.shopKind,
      table.shopId,
      table.createdAt,
    ),
    actionCheck: check(
      'ck_beautytop_growth_action',
      sql`${table.action} IN ('MENU_CLARITY', 'SHOWCASE', 'PRICE_CHANGE')`,
    ),
    kindCheck: check('ck_beautytop_growth_kind', sql`${table.shopKind} IN ('SHOP', 'PERSON')`),
  }),
);

/***
 * recent views (최근 본 상품)
 */
export const userRecentViews = pgTable(
  'recent_views',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    productId: varchar('product_id', { length: 255 }).notNull(),
    ...timestampColumns,
  },
  (table) => ({
    userProductUniqueIdx: unique().on(table.userId, table.productId),
  }),
);

//  business_licenses (사업자등록번호)
/**
 * 첨부파일을 업로드하면 사업자 번호, 사업자 대표이름은 입력 X,
 * 첨부파일을 업로드하지 않으면 사업자 번호, 사업자 대표이름은 입력필수.
 */
export const businessLicenses = pgTable(
  'business_licenses',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    shopId: uuid('shop_id').references(() => shops.id, { onDelete: 'cascade' }),
    businessNumber: varchar('business_number', { length: 10 }),
    representativeName: varchar('representative_name', { length: 100 }), // 대표자명
    status: statusEnum('status').notNull().default('under_review'),
    reviewComment: text('review_comment'), // 검토 코멘트
    verifiedAt: timestamp('verified_at'), // 인증 완료 일시
    deletedAt: timestamp('deleted_at'), // 삭제 일시
    fileUrl: varchar('file_url', { length: 1024 }), // 증빙 검증 파일 url
    // 부가 정보 저장 가능
    metadata: jsonb('metadata'),
    // 등록한 계정의 테넌트(= users.tenant_id, 아래 FK 가 지킨다). 사업자번호는 이 테넌트 안에서만 unique 다(ADR-0056).
    tenantId: varchar('tenant_id', { length: 64 })
      .references(() => tenants.id)
      .notNull(),
    ...timestampColumns,
  },
  (table) => ({
    tenantBusinessNumberUniqueIdx: unique('business_licenses_tenant_id_business_number_unique').on(
      table.tenantId,
      table.businessNumber,
    ),
    accountTenantFk: foreignKey({
      name: 'business_licenses_account_tenant_fk',
      columns: [table.userId, table.tenantId],
      foreignColumns: [users.id, users.tenantId],
    }).onDelete('cascade'),
    userUniqueIdx: unique().on(table.userId), // 사용자당 하나의 사업자 등록만 허용
    shopUniqueIdx: unique().on(table.shopId), // 상점당 하나의 사업자 등록만 허용
    verificationOrFullInfo: check(
      'business_licenses_verification_or_full_info',
      sql`${table.fileUrl} is not null OR (${table.businessNumber} is not null AND ${table.representativeName} is not null)`,
    ),
  }),
);

// ==================== 번호 인증 테이블 ====================
export const phoneVerifications = pgTable(
  'phone_verifications',
  {
    id: serial('id').primaryKey(),
    phoneNumber: varchar('phone_number', { length: 20 }).notNull(),
    code: varchar('code', { length: 6 }).notNull(),

    // 용도 구분
    purpose: phoneVerificationPurposeEnum('purpose').notNull(), // 'phone_verify' | 'pin_reset' ...
    // 어느 테넌트 화면의 인증인가 — 같은 번호로 다른 테넌트에서 동시에 진행되는 인증과 엉키지 않게 조회 키에 들어간다(ADR-0056).
    // DB 기본값은 없다 — 인증을 시작하는 곳이 정한다.
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),

    // 발송 채널
    channel: varchar('channel', { length: 10 }).default('SMS').notNull(), // 'SMS' | 'KAKAO'

    // 검증 관련
    isVerified: boolean('is_verified').default(false).notNull(),
    verifiedAt: timestamp('verified_at'),
    isExpired: boolean('is_expired').default(false).notNull(),

    // 보안 관련
    attempts: integer('attempts').default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),

    // 시간 관련
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    tenantPhoneNumberIdx: index('phone_verifications_tenant_id_phone_number_idx').on(table.tenantId, table.phoneNumber),
    purposeIdx: index('phone_verifications_purpose_idx').on(table.purpose),
  }),
);

// ==================== 로그인 시도 ====================
// 계정마다 연속으로 틀린 횟수와 잠긴 시각. IP 가 아니라 계정에 센다 — 호출자가 서버(auth-web)라 IP 는 하나로 뭉친다.
// users 에 두지 않는 건 계정 행을 그대로 돌려주는 응답·타입에 이 값이 섞이지 않게 하려는 것이다.
export const loginAttempts = pgTable('login_attempts', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  failedCount: integer('failed_count').notNull().default(0),
  lockedUntil: timestamp('locked_until', { withTimezone: true }),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

// ==================== 이메일 코드(OTP) 인증 테이블 ====================
// phone_verifications 미러 — 채널만 이메일. 6자리 코드/3분 만료/시도 제한.
export const emailVerifications = pgTable(
  'email_verifications',
  {
    id: serial('id').primaryKey(),
    email: varchar('email', { length: 320 }).notNull(),
    code: varchar('code', { length: 6 }).notNull(),

    // 용도 구분
    purpose: emailVerificationPurposeEnum('purpose').notNull(),
    // phone_verifications.tenant_id 와 같다.
    tenantId: varchar('tenant_id', { length: 64 }).notNull(),

    // 검증 관련
    isVerified: boolean('is_verified').default(false).notNull(),
    verifiedAt: timestamp('verified_at'),
    isExpired: boolean('is_expired').default(false).notNull(),

    // 보안 관련
    attempts: integer('attempts').default(0).notNull(),
    maxAttempts: integer('max_attempts').default(3).notNull(),

    // 시간 관련
    expiresAt: timestamp('expires_at').notNull(),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    tenantEmailIdx: index('email_verifications_tenant_id_email_idx').on(table.tenantId, table.email),
    purposeIdx: index('email_verifications_purpose_idx').on(table.purpose),
  }),
);

/*───────────────────────────
 * OAUTH 2.0 (Authorization Code + PKCE) — IdP role
 *──────────────────────────*/
export const oauthClients = pgTable(
  'oauth_clients',
  {
    clientId: varchar('client_id', { length: 64 }).primaryKey(),
    clientType: oauthClientTypeEnum('client_type').default('confidential').notNull(),
    clientSecretHash: varchar('client_secret_hash', { length: 255 }).notNull(),
    previousSecretHash: varchar('previous_secret_hash', { length: 255 }),
    secretRotatedAt: timestamp('secret_rotated_at'),
    redirectUris: jsonb('redirect_uris').$type<string[]>().notNull(),
    postLogoutRedirectUris: jsonb('post_logout_redirect_uris').$type<string[] | null>(),
    allowedScopes: jsonb('allowed_scopes').$type<string[] | null>(),
    // 고정 테넌트 앱(쇼핑몰 등)의 테넌트. 비어 있으면 웹 직원 앱이다 — 토큰 테넌트를 등록된 리디렉트 주소의 host
    // (테넌트 도메인)로 정한다.
    tenantId: varchar('tenant_id', { length: 64 }).references(() => tenants.id),
    isActive: boolean('is_active').default(true).notNull(),
    deactivatedAt: timestamp('deactivated_at'),
    ...timestampColumns,
  },
  (table) => ({
    isActiveIdx: index('oauth_clients_is_active_idx').on(table.isActive),
  }),
);

export const oauthAuthorizationCodes = pgTable(
  'oauth_authorization_codes',
  {
    code: varchar('code', { length: 128 }).primaryKey(),
    clientId: varchar('client_id', { length: 64 })
      .references(() => oauthClients.clientId)
      .notNull(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    redirectUri: varchar('redirect_uri', { length: 1024 }).notNull(),
    codeChallenge: varchar('code_challenge', { length: 256 }).notNull(),
    codeChallengeMethod: oauthCodeChallengeMethodEnum('code_challenge_method').notNull(),
    scope: varchar('scope', { length: 1024 }),
    nonce: varchar('nonce', { length: 512 }),
    expiresAt: timestamp('expires_at').notNull(),
    consumedAt: timestamp('consumed_at'),
    createdAt: timestamp('created_at').defaultNow().notNull(),
  },
  (table) => ({
    expiresAtIdx: index('oauth_codes_expires_at_idx').on(table.expiresAt),
    userClientIdx: index('oauth_codes_user_client_idx').on(table.userId, table.clientId),
  }),
);

export const oauthTokens = pgTable(
  'oauth_tokens',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    userId: uuid('user_id')
      .references(() => users.id, { onDelete: 'cascade' })
      .notNull(),
    clientId: varchar('client_id', { length: 64 })
      .references(() => oauthClients.clientId)
      .notNull(),
    refreshToken: text('refresh_token').notNull(),
    scope: varchar('scope', { length: 1024 }),
    isRevoked: boolean('is_revoked').default(false).notNull(),
    expiresAt: timestamp('expires_at').notNull(),
    rotatedFrom: uuid('rotated_from'),
    // 이 세션의 토큰 테넌트. 갱신은 같은 테넌트로만 한다. 비어 있으면 이 칸 전에 발급된 세션이다.
    tenantId: varchar('tenant_id', { length: 64 }).references(() => tenants.id, { onDelete: 'cascade' }),
    ...timestampColumns,
  },
  (table) => ({
    refreshTokenUniqueIdx: uniqueIndex('oauth_tokens_refresh_token_idx').on(table.refreshToken),
    userClientIdx: index('oauth_tokens_user_client_idx').on(table.userId, table.clientId),
  }),
);

/**
 * 블랙리스트 관리 테이블
 * 레코드가 존재하면서 deletedAt이 nulll이면  = 블랙리스트
 * 레코드가 없거나 deletedAt이 null이 아니면 = 정상 고객
 */
export const blacklists = pgTable('blacklists', {
  id: uuid('id').primaryKey().defaultRandom(),
  userId: uuid('user_id')
    .notNull()
    .references(() => users.id, { onDelete: 'cascade' })
    .unique(),
  // 사유
  reason: text('reason').notNull(),
  // 내부 메모 (CS팀용)
  internalNote: text('internal_note'),
  // 등록 정보
  createdBy: uuid('created_by').references(() => users.id), // 등록한 관리자 ID
  createdAt: timestamp('created_at')
    .default(sql`now()`)
    .notNull(),
  updatedAt: timestamp('updated_at')
    .default(sql`now()`)
    .notNull(),
  deletedAt: timestamp('deleted_at'),
  deletedBy: uuid('deleted_by').references(() => users.id), // 블랙리스트 해제한 관리자 ID
});

/*───────────────────────────
 * RELATIONS
 *──────────────────────────*/

// Relations
export const usersRelations = relations(users, ({ many, one }) => ({
  tokens: many(tokens),
  userRoles: many(userRoleAssignments),
  profile: one(profiles, {
    fields: [users.id],
    references: [profiles.userId],
  }),
  identities: many(userIdentities),
  consents: one(userConsents, {
    fields: [users.id],
    references: [userConsents.userId],
  }),
  shop: one(shops, {
    fields: [users.id],
    references: [shops.userId],
  }),
  businessLicenses: many(businessLicenses),
  blacklist: one(blacklists, {
    fields: [users.id],
    references: [blacklists.userId],
  }),
  wishlist: many(wishlist),
  recentViews: many(userRecentViews),
  createdBlacklists: many(blacklists, {
    relationName: 'createdBy',
  }),
  deletedBlacklists: many(blacklists, {
    relationName: 'deletedBy',
  }),
}));

export const tokensRelations = relations(tokens, ({ one }) => ({
  user: one(users, {
    fields: [tokens.userId],
    references: [users.id],
  }),
}));

export const rolesRelations = relations(roles, ({ many }) => ({
  userRoles: many(userRoleAssignments),
}));

export const userRoleAssignmentsRelations = relations(userRoleAssignments, ({ one }) => ({
  user: one(users, {
    fields: [userRoleAssignments.userId],
    references: [users.id],
  }),
  role: one(roles, {
    fields: [userRoleAssignments.roleId],
    references: [roles.roleId],
  }),
}));

export const profilesRelations = relations(profiles, ({ one }) => ({
  user: one(users, {
    fields: [profiles.userId],
    references: [users.id],
  }),
}));

export const userIdentitiesRelations = relations(userIdentities, ({ one }) => ({
  user: one(users, {
    fields: [userIdentities.userId],
    references: [users.id],
  }),
}));

export const userConsentsRelations = relations(userConsents, ({ one }) => ({
  user: one(users, {
    fields: [userConsents.userId],
    references: [users.id],
  }),
}));

export const shopsRelations = relations(shops, ({ one, many }) => ({
  user: one(users, {
    fields: [shops.userId],
    references: [users.id],
  }),
  businessLicenses: many(businessLicenses),
}));

export const userWishlistRelations = relations(wishlist, ({ one }) => ({
  user: one(users, {
    fields: [wishlist.userId],
    references: [users.id],
  }),
}));

export const userRecentViewsRelations = relations(userRecentViews, ({ one }) => ({
  user: one(users, {
    fields: [userRecentViews.userId],
    references: [users.id],
  }),
}));

export const businessLicensesRelations = relations(businessLicenses, ({ one }) => ({
  user: one(users, {
    fields: [businessLicenses.userId],
    references: [users.id],
  }),
  shop: one(shops, {
    fields: [businessLicenses.shopId],
    references: [shops.id],
  }),
}));

export const blacklistsRelations = relations(blacklists, ({ one }) => ({
  user: one(users, {
    fields: [blacklists.userId],
    references: [users.id],
  }),
  createdByUser: one(users, {
    fields: [blacklists.createdBy],
    references: [users.id],
    relationName: 'createdBy',
  }),
  deletedByUser: one(users, {
    fields: [blacklists.deletedBy],
    references: [users.id],
    relationName: 'deletedBy',
  }),
}));

/*───────────────────────────
 * TABLES ONLY SCHEMA (enum 제외)
 *──────────────────────────*/
export const userServiceTables = {
  ...attendanceTables,
  users,
  roles,
  iamPermissions,
  iamRolePermissions,
  iamInitialGrantDeliveries,
  iamAuditLogs,
  piiAccessLogs,
  piiAccessReviews,
  tenants,
  tenantDomains,
  userRoleAssignments,
  userIdentities,
  businessLicenses,
  shops,
  userConsents,
  tokens,
  cafe24Tokens,
  cafe24Links,
  cafe24Snapshots,
  profiles,
  blacklists,
  wishlist,
  beautytopSavedShops,
  beautytopGrowthNotes,
  userRecentViews,
  phoneVerifications,
  loginAttempts,
  emailVerifications,
  oauthClients,
  oauthAuthorizationCodes,
  oauthTokens,
} as const;

/*───────────────────────────
 * RELATIONS ONLY SCHEMA
 *──────────────────────────*/
export const userServiceRelations = {
  usersRelations,
  tokensRelations,
  rolesRelations,
  userRoleAssignmentsRelations,
  profilesRelations,
  userIdentitiesRelations,
  userConsentsRelations,
  shopsRelations,
  userWishlistRelations,
  userRecentViewsRelations,
  businessLicensesRelations,
  blacklistsRelations,
} as const;

/*───────────────────────────
 * ENUMS ONLY SCHEMA
 *──────────────────────────*/
export const userServiceEnums = {
  tokenTypeEnum,
  providerTypeEnum,
  shopTypeEnum,
  statusEnum,
  phoneVerificationPurposeEnum,
  emailVerificationPurposeEnum,
  oauthCodeChallengeMethodEnum,
  tenantStatusEnum,
} as const;

/*───────────────────────────
 * COMPLETE SCHEMA (테이블 + 관계만, enum 제외)
 *──────────────────────────*/
export const userServiceSchema = {
  ...userServiceTables,
  ...userServiceRelations,
} as const;

/*───────────────────────────
 * TYPE EXPORTS
 *──────────────────────────*/
export type UserServiceSchema = typeof userServiceSchema;
export type UserServiceTx = TxFor<UserServiceSchema>;
export type UserServiceTables = typeof userServiceTables;
export type UserServiceEnums = typeof userServiceEnums;

export type User = typeof users.$inferSelect;
// 운영자 성질은 계정 응답에 싣지 않는다 — 판정은 iam 이 DB 에서 한다.
// 응답에 싣는 계정 모양. 계정의 테넌트는 읽기 전환(ADR-0056) 전까지 응답에 새로 싣지 않는다.
export type UserWithoutPassword = Omit<User, 'password' | 'isPlatformOperator' | 'tenantId'>;
export type Shop = typeof shops.$inferSelect;
export type Wishlist = typeof wishlist.$inferSelect;
export type BeautytopSavedShop = typeof beautytopSavedShops.$inferSelect;
export type RecentView = typeof userRecentViews.$inferSelect;
export type BusinessLicense = typeof businessLicenses.$inferSelect;
export type Cafe24Token = typeof cafe24Tokens.$inferSelect;
export type Cafe24Link = typeof cafe24Links.$inferSelect;
export type Cafe24Snapshot = typeof cafe24Snapshots.$inferSelect;

export type ShopType = (typeof shopTypeEnum.enumValues)[number];
export const SHOP_TYPES = shopTypeEnum.enumValues;
