# 템플릿 게시하기 페이지 — 작업 계획

설계: `docs/superpowers/specs/2026-12-02-template-publish-page-design.md`. 태스크가 끝날 때마다 보고하고 검토·커밋한 뒤 다음으로 간다.

## 태스크

- [x] **1. ugc 검사 결과 칸** — `almond_templates.print_check` jsonb 추가, 마이그 생성(`db:generate:ugc-service -- --name add-almond-template-print-check`), `UpsertAlmondTemplateDto.printCheck`, manager 가 검사 없이 디자인이 바뀌면 비움, 매퍼·어드민 응답 DTO, 스펙.
- [x] **2. 스토어프론트 편집기가 검사 결과를 보냄** — `bleedGaps(design)` 추가(테스트), 디자이너 모드 저장(`use-template-storage` persist)이 `printIssues`·`printWarnings`·`bleedGaps` 를 `printCheck` 로 실어 보냄.
- [x] **3. core 게시에 배송비 그룹·권한 좁히기** — 게시 DTO `shippingGroupCode`(형식 검증), `writeVersion` 이 버전에 씀, `description` 빈 값 허용. 게시 API 는 `marketing.almond_template.publish`·`write` 만 본다(전체 상품·가격 쓰기 권한 요구를 뺀다), 어드민 게시 버튼 판정도 같이. 스펙.
- [x] **4. 스토어프론트 상세 자리 + 미리보기** — 템플릿 상품은 `description` 을 상세 본문 히어로 아래에 그림(맨 아래 중복 제거), `/almond-template/preview` 경로(디자이너 권한, postMessage 로 초안 받기, origin 검사).
- [x] **5. 어드민 게시 페이지** — `/mall/almond-templates/[id]/publish`: 검사 단계, 상품 정보(배송비 그룹), 옵션·가격(기존 단계 재사용 + 종류별 가격 시작값 `kind-defaults.ts`), 미리보기·게시(덧붙일 내용, AI 초안, 새 창 미리보기). 목록의 "게시하기"가 이 페이지로 간다. screen-access·뮤테이션 게이트·스펙.
- [x] **6. 마무리** — 전체 type-check·jest·vitest, 브랜치 전체를 Codex 리뷰 + 새 Claude 리뷰 에이전트(설계 문서와 코드만 주고 결론은 주지 않음)로 각각 리뷰, 지적 반영, PR.

## 배포 때 (운영)

- [ ] 배포 전: 라이브 ugc 템플릿 중 `product_id` 가 core 연결표(`print_template_products`)에 없는 게시 템플릿 수 조회 — 있으면 상품 권한 가진 사람이 다시 게시로 연결
- [ ] ugc 마이그(expand) → UGC(BundleA→B, `CORE_SERVICE_URL`·`CORE_INTERNAL_KEY` 추가) → Core → AdminWeb → 라이브 description 한 줄 비우기 → Storefront. UGC·Core 배포 사이에는 템플릿 게시·연결을 하지 않는다
- [ ] 템플릿 상품 버전 `description` 의 `업종 · 용도` 한 줄 비우기
- [ ] 디자이너 계정에 아몬드템플릿 조회·관리·상품 게시 권한 부여(전체 상품·가격 권한은 주지 않는다)
- [ ] 기존 템플릿은 편집기에서 한 번 저장해 인쇄 전 확인을 남겨야 게시·다시 게시된다
