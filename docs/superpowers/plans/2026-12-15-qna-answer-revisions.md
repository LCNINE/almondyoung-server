# 1:1 문의 답변 수정 이력 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 답변을 다른 관리자가 덮어써도 이전 버전이 남고, 문의 상세 오른쪽에서 버전을 세로 그래프로 이어 보며 앞 버전과 바뀐 줄을 본다.

**Architecture:** ugc-service 에 `answer_revisions` 테이블을 더해 `updateAnswer` 가 덮어쓰기 직전 버전을 같은 트랜잭션으로 쌓는다. 관리자 전용 조회 라우트 하나로 이력을 주고, admin-web 은 사이드바에 이력 카드를 그린다. 줄 비교는 화면에서 LCS 로 한다.

**Tech Stack:** NestJS + Drizzle(ugc-service), Next.js + React Query(admin-web), jest.

**Spec:** 시안 https://claude.ai/artifact/EvMd4mhkjzCpVHTYj2gfSE (채팅에서 합의한 수정 이력 그래프)

## Global Constraints

- 새 라우트는 `@RequirePermission('cs.inquiry.read')`.
- 스키마 변경은 추가만(expand). 마이그는 `npm run db:generate:ugc-service -- --name add-answer-revisions`, schema·sql·meta 한 커밋.
- 이력은 배포 뒤 수정분부터 쌓인다. 기존 답변의 과거는 복원하지 않는다.
- 화면 문구에 특수 인용부호 금지, 주석은 로직 흐름 한 줄만, 강조 색은 주황 금지.
- jest 는 `--maxWorkers=2`, 바뀐 파일 스펙만.

## Review Focus

- 내용이 그대로인 수정(저장만 다시 누름) → 이력이 쌓이지 않는다. Task 1 테스트.
- 답변 삭제 → 이력도 같이 사라진다(cascade). 다시 등록하면 새 첫 답변.
- 이력이 없는 답변 → 이력 카드에 현재 버전 하나만, 비교 표시 없음. Task 3 확인.
- 같은 줄이 여러 번 나오는 답변(빈 줄 등) → 비교가 엉뚱한 줄을 지우지 않는다. Task 2 LCS 테스트.
- 답변이 없는 문의 → 이력 카드를 그리지 않는다.

---

### Task 1: ugc-service 이력 저장·조회

**Files:**
- Modify: `apps/ugc-service/src/db/schema.ts` (answers 아래 `answerRevisions`)
- Create: `apps/ugc-service/drizzle/<timestamp>_add-answer-revisions.sql` + meta (generate)
- Modify: `apps/ugc-service/src/qna/qna.service.ts` (`updateAnswer`, 새 `listAnswerRevisions`)
- Modify: `apps/ugc-service/src/qna/qna.controller.ts` (GET `admin/questions/:id/answer/revisions`)
- Create: `apps/ugc-service/src/qna/dto/answer-revision-response.dto.ts`
- Modify: `apps/ugc-service/src/qna/types.ts`, `mappers/qna.mapper.ts`
- Test: `apps/ugc-service/src/qna/qna.service.spec.ts`

**Interfaces:**
- Produces: 테이블 `answer_revisions(id uuid pk, answer_id uuid fk→answers cascade, admin_user_id uuid, content text, written_at timestamp, created_at timestamp)`, index on answer_id.
  - `written_at` = 그 버전이 쓰인 시각(덮이기 전 answers.updated_at), `created_at` = 덮인 시각.
- Produces: `QnaService.listAnswerRevisions(questionId: string, tx?): Promise<AnswerRevisionEntity[]>` — written_at 오름차순.
- Produces: GET `/qna/admin/questions/:id/answer/revisions` → `AnswerRevisionResponseDto[]` `{ id, adminUserId, content, writtenAt }` (ISO 문자열).

- [ ] **Step 1: 실패 테스트** — `describe('QnaService.updateAnswer — 이전 버전 보관')`
  - `'덮어쓰기 전 버전을 이력에 남긴다'`: 기존 `{id:'a1', adminUserId:'admin-a', content:'old', updatedAt: T}` → `updateAnswer('admin-b','q1',{content:'new'})` 뒤 insert 된 행이 `{answerId:'a1', adminUserId:'admin-a', content:'old', writtenAt: T}`.
  - `'내용이 같으면 이력도 수정도 남기지 않는다'`: content 'old' 로 수정 → insert 0건, 반환은 기존 답변.
  - `'답변이 없으면 NotFound'`.
- [ ] **Step 2: 실행해 실패 확인** — `npx jest apps/ugc-service/src/qna/qna.service.spec.ts --maxWorkers=2`
- [ ] **Step 3: 스키마 + 마이그 generate, `updateAnswer` 는 기존 행을 먼저 읽고(없으면 NotFound, 같으면 그대로 반환) revision insert → update. `listAnswerRevisions` 는 answers 와 inner join 으로 question_id 필터.**
- [ ] **Step 4: 컨트롤러 라우트 + DTO + 매퍼. `npx jest apps/ugc-service/src/qna libs/authorization --maxWorkers=2` 통과(route-classification 포함).**
- [ ] **Step 5: 커밋**

### Task 2: admin-web API·훅·줄 비교

**Files:**
- Modify: `apps/admin-web/src/lib/types/dto/qna.ts` (`AnswerRevisionDto`)
- Modify: `apps/admin-web/src/lib/api/domains/qna/index.ts` (`getAnswerRevisions(questionId)`)
- Modify: `apps/admin-web/src/lib/services/qna/query-keys.ts`, `queries.ts` (`useAnswerRevisions(questionId, enabled)`)
- Create: `apps/admin-web/src/features/cs/qna/lib/diff-lines.ts` + `diff-lines.spec.ts`

**Interfaces:**
- Produces: `qnaQueryKeys.revisions(id)` = `['qna','question',id,'revisions']` — `useUpdateAnswer` 의 `qnaQueryKeys.all` 무효화가 그대로 덮는다.
- Produces: `diffLines(prev: string | null, next: string): { kind: 'same' | 'add' | 'del'; text: string }[]` — prev null 이면 전부 same. 줄 단위 LCS, 지운 줄을 같은 자리의 추가 줄보다 먼저.

- [ ] **Step 1: 실패 테스트** — 한 줄 바뀜(del 뒤 add), 줄 추가, prev null, 빈 줄이 반복되는 글에서 엉뚱한 줄을 지우지 않음.
- [ ] **Step 2: `npm run test:admin-web -- diff-lines --maxWorkers=2` 실패 확인 → 구현 → 통과**
- [ ] **Step 3: API·키·훅 추가, `npm run type-check`**
- [ ] **Step 4: 커밋**

### Task 3: admin-web 이력 카드 + 불러오기

**Files:**
- Create: `apps/admin-web/src/features/cs/qna/components/answer-history/index.tsx`
- Create: `apps/admin-web/src/features/cs/qna/components/answer-draft-context.tsx`
- Modify: `apps/admin-web/src/features/cs/qna/components/question-sidebar/index.tsx` (고객 카드 아래)
- Modify: `apps/admin-web/src/features/cs/qna/components/answer-form/index.tsx` (불러온 내용 받기, N번 수정됨)
- Modify: `apps/admin-web/src/app/(admin)/cs/qna/[id]/page.tsx` (Provider 로 감쌈)

**Interfaces:**
- Consumes: Task 2 의 `useAnswerRevisions`, `diffLines`.
- Produces: `AnswerDraftProvider`, `useAnswerDraft(): { pending: string | null; load(text: string): void; clear(): void }`.

- [ ] **Step 1: 이력 카드** — 노드 = 이력 + 현재 답변(question.answer). 첫 노드 "첫 답변", 이후 "수정 N", 마지막에 "현재" 칩. 노드마다 작성자(useOptionalAdminUser)·시각·"X 답변을 덮어씀 · n줄 추가 · m줄 삭제". 선택한 버전은 앞 버전과 diffLines 결과를 보여 주고, 지난 버전이면 "이 버전을 답변 칸에 불러오기". 답변 없으면 카드 없음. 기본 선택 = 현재.
- [ ] **Step 2: 불러오기** — load → AnswerEditor 가 pending 을 content 로 넣고 clear, toast "답변 칸에 불러왔어요. 수정하기를 눌러야 반영돼요".
- [ ] **Step 3: `npm run type-check`, `npm run test:admin-web -- cs/qna --maxWorkers=2`, admin-web 게이트 스펙 통과**
- [ ] **Step 4: 커밋**
