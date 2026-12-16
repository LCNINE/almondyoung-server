# CLAUDE.md - 아몬드영 스토어프론트

이 문서는 Claude Code가 이 프로젝트에서 작업할 때 참고하는 가이드라인입니다.

## 디자인 시스템 (UI 작업 시 필독)

**UI(컴포넌트·화면·스타일)를 만들거나 수정할 때는 반드시 [`DESIGN.md`](./DESIGN.md)를 먼저 읽고 그 규격(Karrot/Seed Design 기반)을 따른다.** 색·라운드·보더·포커스링은 `src/styles/globals.css`의 CSS 변수에 이미 매핑돼 있으니 하드코딩 hex 대신 시맨틱 유틸을 쓴다.

- 색은 라이브 팔레트(DESIGN.md 2장). 기본 버튼·강조 `bg-primary` = 주황 `#ffa500` · 헤더 `bg-header-background`(스톤) · 공지 띠 `bg-header-border` · 섹션 제목 강조 낱말 `text-mint` · 할인율·할인 금액 `text-red-500`(상세·장바구니·결제 공통) · 멤버십 가격은 주황
- `mint`·`pink`·`purple`·`ink` 는 역할 이름으로 남은 토큰이고 값은 라이브 색이다(mint·purple=주황, pink=빨강, ink=`#20232a`)
- 텍스트 `text-foreground`(#000000) · 보조 `text-muted-foreground`
- 면 `bg-muted`(#f7f8f9)·`bg-secondary`(#f3f4f5) · 보더 `border-border`(#d9d9d9)
- 4px 그리드, radius 8/12/16/24px, 그림자 3단계, 스프링 모션 금지
- 옛 주황 `#ff6600`·`#f29219` 신규 사용 금지

## 프로젝트 개요

- **프로젝트명**: 아몬드영 스토어프론트 (medusa-next)
- **타입**: Next.js 15 기반 이커머스 프론트엔드
- **백엔드**: Medusa V2
- **패키지 매니저**: npm (모노레포 통일을 위해 yarn → npm 마이그레이션 완료)

## 기술 스택

- **프레임워크**: Next.js 15 (App Router, Turbopack)
- **언어**: TypeScript (strict mode)
- **스타일링**: Tailwind CSS v4
- **UI 라이브러리**: shadcn/ui (Radix UI 기반)
- **상태 관리**: Next.js fetch tags (우선), 필요시 Zustand
- **폼 처리**: React Hook Form + Zod
- **결제**: 토스페이먼츠
- **애니메이션**: Framer Motion

## 자주 사용하는 명령어

```bash
# 개발 서버 실행 (포트 8001)
npm run dev

# 프로덕션 빌드
npm run build

# 프로덕션 서버 실행
npm start

# 린트 검사
npm run lint

# shadcn/ui 컴포넌트 추가
npx shadcn@latest add [component-name]
```

## 폴더 구조

```
src/
├── app/                    # Next.js App Router 페이지
│   └── [countryCode]/      # 국가 코드 기반 라우팅
│       ├── (auth)/         # 인증 관련 페이지
│       ├── (main)/         # 메인 페이지 (홈, 카테고리, 상품)
│       └── (mypage)/       # 마이페이지
├── components/             # 공통 컴포넌트
│   └── ui/                 # shadcn/ui 컴포넌트
├── domains/                # 도메인별 비즈니스 로직
│   ├── auth/               # 인증 (로그인, 회원가입)
│   ├── products/           # 상품
│   ├── order/              # 주문
│   ├── reviews/            # 리뷰
│   ├── payment/            # 결제
│   └── membership/         # 멤버십
├── lib/                    # 유틸리티, API 클라이언트
│   ├── api/                # API 호출 함수
│   ├── types/              # 전역 타입 정의
│   └── utils/              # 유틸리티 함수
├── hooks/                  # 전역 커스텀 훅
└── contexts/               # React Context
```

## 타입 정의 정책 (dto vs ui)

타입은 **레이어별로 분리**하여 관리합니다.

```
src/lib/types/
├── dto/          # API 응답/요청의 정확한 형태 (서버 DTO 미러링)
├── ui/           # dto를 확장한 프레젠테이션 타입
└── common/       # 공통 타입 (필터, 페이지네이션 등)
```

### 사용 규칙

| 레이어 | 사용할 타입 | 예시 |
|--------|------------|------|
| **API 함수** (`lib/api/`) | `dto` | `api<ReviewResponseDto>(...)` |
| **Server Action** | `dto` (입력) / `ui` (반환) | 변환 지점 |
| **SSR 페이지** (`page.tsx`) | `ui` | `const data: ReviewDetail = ...` |
| **컴포넌트** | `ui` | `props: { review: ReviewDetail }` |

### dto 타입 (`@/lib/types/dto/`)

- 서버 API 응답/요청의 **정확한 형태**를 정의
- `*ResponseDto`, `*Dto` 네이밍
- **오직 `lib/api/` 내 API 함수에서만 import**
- 컴포넌트, 페이지에서 직접 import 금지

### ui 타입 (`@/lib/types/ui/`)

- dto를 `extends`하여 프레젠테이션용 타입 정의
- UI 친화적 네이밍 (Dto 접미사 제거)
- **페이지, 컴포넌트, hooks에서 사용**
- 나중에 UI 전용 computed 필드 추가 가능

```tsx
// dto: 서버 응답 그대로
interface ReviewResponseDto {
  id: string
  rating: number
  // ...
}

// ui: dto 확장 (현재는 alias, 필요시 필드 추가)
interface ReviewDetail extends ReviewResponseDto {}
```

```tsx
// ✅ 올바른 사용
// lib/api/ugc/reviews.ts (API 함수)
import type { ReviewResponseDto } from "@/lib/types/dto/ugc"

// components/reviews/review-card.tsx (컴포넌트)
import type { ReviewDetail } from "@/lib/types/ui/ugc"

// ❌ 잘못된 사용
// components/reviews/review-card.tsx (컴포넌트에서 dto 직접 import)
import type { ReviewResponseDto } from "@/lib/types/dto/ugc" // 금지!
```

### Request DTO는 dto에만 존재

`Create*Dto`, `Update*Dto`, `*QueryDto` 등 요청용 타입은 API 호출에서만 사용하므로 ui 타입을 만들지 않습니다.

## 핵심 규칙

### 1. 파일/폴더 명명 규칙

- **모든 파일과 폴더**: `kebab-case` 사용
- PascalCase, camelCase 파일명 금지

```bash
# 올바른 예
src/components/product-card/index.tsx
src/domains/auth/hooks/use-auth-storage.ts

# 잘못된 예
src/components/ProductCard/index.tsx
src/domains/auth/hooks/useAuthStorage.ts
```

### 2. UI 컴포넌트 규칙

- **shadcn/ui 기본 컴포넌트 최대한 활용**
- MedusaUI (`@medusajs/ui`) 절대 사용 금지
- **shadcn/ui 컴포넌트 소스(`@/components/ui/`)의 CSS를 직접 수정하지 마세요**
  - 커스텀 스타일이 필요하면 Tailwind 클래스를 props로 전달하거나 래퍼 컴포넌트를 만드세요
  - `variants`를 추가해야 한다면 래퍼 컴포넌트에서 확장하세요

```tsx
// 올바른 임포트
import { Button } from "@/components/ui/button"
import { Card } from "@/components/ui/card"

// 잘못된 임포트
import { Button } from "@medusajs/ui" // 금지!
```

```tsx
// ✅ 올바른 스타일 확장 - className props 사용
<Button className="my-custom-class">Click</Button>

// ✅ 올바른 스타일 확장 - 래퍼 컴포넌트 생성
// @/components/shared/custom-button.tsx
export function CustomButton(props) {
  return <Button {...props} className={cn("custom-styles", props.className)} />
}

// ❌ 잘못된 방법 - @/components/ui/button.tsx 직접 수정 금지!
```

### 2-1. Link 컴포넌트 규칙

- **내부 링크는 반드시 `LocalizedClientLink` 사용**
- Next.js의 `Link`를 직접 사용하지 마세요 (국가 코드 라우팅 처리가 필요)

```tsx
// ✅ 올바른 사용
import LocalizedClientLink from "@/components/shared/localized-client-link"

<LocalizedClientLink href="/products">상품 목록</LocalizedClientLink>

// ❌ 잘못된 사용
import Link from "next/link"
<Link href="/products">상품 목록</Link> // 국가 코드 처리 안됨!
```

### 3. 도메인 구조 (캐시 지역성 원칙)

- 함께 수정되는 파일을 같은 폴더에 배치
- 기능 단위로 폴더 구성

```
domains/{domain}/{feature}/
├── components/     # UI 컴포넌트
├── hooks/          # 커스텀 훅 (필요시)
├── types/          # 타입 정의 (필요시)
├── schemas/        # Zod 스키마 (필요시)
└── templates/      # 페이지 템플릿 (필요시)
```

### 4. 컴포넌트 작성 규칙

```tsx
// 1. imports
import { useState } from "react"
import { Button } from "@/components/ui/button"

// 2. types
interface ProductCardProps {
  product: Product
}

// 3. component
export default function ProductCard({ product }: ProductCardProps) {
  // hooks
  const [isLoading, setIsLoading] = useState(false)

  // handlers
  const handleClick = () => {
    // ...
  }

  // render
  return <div>{/* ... */}</div>
}
```

### 5. 서버 컴포넌트 우선

- 가능한 서버 컴포넌트 사용
- `"use client"` 지시문 최소화
- 클라이언트 컴포넌트는 필수인 경우만

### 6. API 호출 규칙

- **모든 백엔드 API 요청은 `api()` 함수를 사용** (`src/lib/api/api.ts`)
- `fetch()`를 직접 호출하지 마세요. `api()` 함수가 인증, 에러 처리, JSON 파싱을 모두 처리합니다.

```tsx
import { api } from "@/lib/api/api"

// 기본 사용법: api<응답타입>(서비스명, 경로, 옵션)
const products = await api<ProductDto[]>("pim", "/products", {
  method: "GET",
  next: { tags: ["products"] },
})
```

#### 서비스 타입 (`BackendService`)

사용 가능한 서비스: `"users"` | `"pim"` | `"medusa"` | `"membership"` | `"fs"` | `"wallet"` | `"wms"` | `"channelAdapter"` | `"notification"` | `"anly"` | `"ugc"`

#### 인증이 필요한 요청 (`withAuth`)

- `withAuth`는 **기본값이 `true`** (명시하지 않으면 인증 포함)
- 인증이 **필요 없는** 공개 API는 `withAuth: false`를 명시

```tsx
// 인증 필요 (기본값, withAuth 생략 가능)
const profile = await api<ProfileDto>("users", "/users/me", {
  method: "GET",
})

// 인증 필요 + 명시적 표기
const updatedProfile = await api<ProfileDto>("users", "/users/me", {
  method: "PATCH",
  body: profileData,
  withAuth: true,
})

// 인증 불필요 (공개 API) - 반드시 withAuth: false 명시
const publicProducts = await api<ProductDto[]>("pim", "/products/public", {
  method: "GET",
  withAuth: false,
})
```

#### 주요 옵션

```tsx
type RequestOptions = {
  method?: string          // HTTP 메서드
  body?: unknown           // 요청 바디 (자동 JSON 직렬화, FormData도 지원)
  params?: Record<string, string>  // URL 쿼리 파라미터
  withAuth?: boolean       // 인증 포함 여부 (기본값: true)
  next?: {
    revalidate?: number | false
    tags?: string[]        // Next.js 캐시 태그
  }
}
```

#### 에러 처리

`api()`는 실패 시 다음 에러를 던집니다:
- `ApiAuthError` (401): 인증 실패
- `HttpApiError` (403, 기타): HTTP 에러
- `ApiNetworkError`: 네트워크 에러

#### 인증이 필요한 mutation (POST/PATCH/DELETE)은 반드시 Server Action + `startTransition`으로 호출

클라이언트 이벤트 핸들러(`onClick` 등)에서 직접 `try-catch`로 감싸면 401 에러가 `error.tsx` Error Boundary로 전파되지 않습니다.
`error.tsx`가 401을 감지하여 토큰 복구(`restore-token`)를 처리하므로, **인증이 필요한 API 호출은 Server Action(`"use server"`)으로 만들고 클라이언트에서 `startTransition`으로 호출**해야 합니다. UNAUTHORIZED 에러는 catch하지 않고 re-throw하여 `error.tsx`로 전파시킵니다.

```tsx
// 클라이언트 컴포넌트에서 Server Action 호출 패턴
import { useTransition } from "react"

const [isPending, startTransition] = useTransition()

const handleSubmit = () => {
  startTransition(async () => {
    try {
      await someServerAction(data)
    } catch (error: unknown) {
      const err = error as Error & { digest?: string }
      // UNAUTHORIZED는 re-throw → error.tsx에서 토큰 복구 처리
      if (err.digest === "UNAUTHORIZED" || err.message === "UNAUTHORIZED") {
        throw error
      }
      // 그 외 에러만 UI에서 처리
      toast.error("실패했습니다. 다시 시도해주세요.")
    }
  })
}
```

### 7. 상태 관리 (fetch tags 우선)

- **서버 상태**: `api()` 함수의 `next.tags` + `revalidateTag()` 사용
- **클라이언트 상태**: 최소한으로, 필요시 Zustand 사용

```tsx
// 데이터 페칭 with tags (api 함수 사용)
const data = await api<ProductDto[]>("pim", "/products", {
  next: { tags: ["products"] },
})

// 캐시 무효화
import { revalidateTag } from "next/cache"
revalidateTag("products")
```

### 8. 스타일링

- Tailwind CSS 유틸리티 클래스 사용
- 인라인 style 지양
- `cn()` 유틸리티로 조건부 클래스 관리

```tsx
import { cn } from "@/lib/utils"
;<div className={cn("flex items-center", isActive && "bg-primary")} />
```

### 9. 폼 처리

```tsx
import { useForm } from "react-hook-form"
import { zodResolver } from "@hookform/resolvers/zod"
import { Form, FormControl, FormField, FormItem } from "@/components/ui/form"
```

### 10. 날짜 포맷팅

- **날짜를 사람이 읽는 문자열로 변환할 때는 반드시 `formatDate` 유틸을 사용하세요** (`@/lib/utils/format-date`)
- `new Date().toLocaleDateString(...)`, `Intl.DateTimeFormat(...)`, `date-fns`의 `format()` 직접 호출 금지
- `parseISO` + `format` 조합 등 파싱/포맷 로직을 컴포넌트마다 재작성하지 마세요

```tsx
import { DATE_FORMATS, formatDate } from "@/lib/utils/format-date"

// 기본: "2024년 6월 14일"
formatDate(order.createdAt)

// 프리셋 사용: "2024.06.14"
formatDate(order.createdAt, DATE_FORMATS.KO_DOT)

// 커스텀 패턴 (date-fns 토큰)
formatDate(order.createdAt, "yyyy/MM/dd HH:mm")

// 유효하지 않은 값의 기본 fallback은 "-" (빈 문자열 등으로 오버라이드 가능)
formatDate(maybeNull, DATE_FORMATS.KO_LONG, "")
```

- 지원 입력: `string | number | Date | null | undefined` (ISO 문자열/타임스탬프/Date 모두 허용)
- 공용 프리셋(`DATE_FORMATS`): `KO_LONG`, `KO_DOT`, `ISO_DATE`, `KO_DOT_TIME`, `KO_LONG_WEEKDAY` — 필요한 프리셋이 없다면 `DATE_FORMATS`에 추가한 뒤 사용하세요

### 11. 다국어 처리 (i18n)

- **사용자에게 노출되는 모든 텍스트는 반드시 다국어 처리해야 합니다.** 한국어 문자열을 JSX/문자열 리터럴로 하드코딩하지 마세요.
- 라이브러리는 `next-intl` (no-i18n-routing 모드). locale 은 URL 의 `[countryCode]` 에서 자동 매핑 (`/kr↔ko`, `/jp↔ja`, `/us↔en`).
- 지원 locale: `ko`, `en`, `ja`.

#### 메시지 파일 구조 (namespace 별 분리)

```
src/i18n/
├── request.ts            # next-intl entry point
├── load-messages.ts      # namespace 파일들을 merge 해서 로드
└── messages/
    ├── ko/{header,cart,checkout,productDetail,...}.json
    ├── en/{header,cart,checkout,productDetail,...}.json
    └── ja/{header,cart,checkout,productDetail,...}.json
```

- 메시지는 **namespace 단위로 파일이 쪼개져** 있습니다. 거대한 단일 JSON 이 아니라 도메인별로 작은 파일로 관리됩니다.
- 키 추가/편집 시 해당 namespace 의 ko/en/ja 3개 파일을 **항상 같이 수정**해야 키 누락이 없습니다.
- 새 namespace 가 필요하면:
  1) `messages/ko/<새이름>.json` 파일 생성
  2) `messages/en/<새이름>.json` 파일 생성
  3) `messages/ja/<새이름>.json` 파일 생성
  4) `src/i18n/load-messages.ts` 의 `MESSAGE_NAMESPACES` 배열에 namespace 이름 추가
- 키 자동완성 / 누락 키 검출은 VSCode i18n-ally 확장으로 처리합니다 (워크스페이스 설정 `.vscode/settings.json` 에 포함). 별도의 typed 메시지 코드는 두지 않습니다.

#### 사용 방법

```tsx
// 서버 컴포넌트
import { getTranslations } from "next-intl/server"
const t = await getTranslations("productDetail.qna")
return <h2>{t("title")}</h2>

// 클라이언트 컴포넌트
"use client"
import { useTranslations } from "next-intl"
const t = useTranslations("productDetail.qna")
return <button>{t("write")}</button>
```

#### 키 네이밍 컨벤션

- 형식: `<namespace>.<group>.<key>`, camelCase, dot-separated (예: `productDetail.qna.title`)
- 코드에서 사용할 때의 `<namespace>` 는 메시지 파일명과 동일 (`productDetail.json` → `t("productDetail...")`)
- ICU 변수: `{name}`, `{count}` 같이 placeholder 사용 — `t("greeting", { name })`
- 리치 텍스트(`<strong>` 등 마크업 포함): `t.rich("totalCount", { count, strong: (chunks) => <span>{chunks}</span> })`

#### 사용자 입력 / 동적 텍스트도 누락하지 않기

- toast 메시지, alert/confirm, aria-label, placeholder, validation error 메시지(zod) 모두 번역 대상
- zod 스키마는 빌더 함수 패턴으로 만들고 호출부에서 `useTranslations` 메시지를 주입 (`buildXxxSchema(messages)`)

#### 범위 외 (현재 다국어화 대상 아님)

- API 응답 데이터(상품명, 카테고리명, 상품 설명) — 백엔드에서 locale 별 컬럼이 준비되기 전까지 그대로 표시
- 가격 단위/포맷 — region 따라 그대로 노출
- 회사 정보 일부(사업자등록번호 등) — 한국 법인 고유 라벨이므로 의미 보존 표기

#### ICU MessageFormat 주의 — 단일 따옴표 이스케이프

ICU MessageFormat 에서 single quote `'` 는 placeholder 이스케이프 문자입니다. 값에 `'{x}' 검색결과` 처럼 작은따옴표로 placeholder 를 감싸면 placeholder 가 동작하지 않고 `{x}` 그대로 출력됩니다.

```jsonc
// ❌ 잘못됨 — {keyword} 가 치환되지 않음
"title": "'{keyword}' 검색결과"

// ✅ 올바름 — 시각적 따옴표를 원하면 유니코드 따옴표 사용
"title": "‘{keyword}’ 검색결과"   // ko/en
"title": "「{keyword}」 検索結果"  // ja

// 또는 작은따옴표를 두 번 적어 literal 로 처리 (가독성 떨어져 비권장)
"title": "''{keyword}'' 검색결과"
```

#### LanguageSwitcher / 신규 page 추가 시

- 헤더(`main-header`)와 모바일 카테고리 시트에 `<LanguageSwitcher />` 가 이미 있으므로 새 페이지에서 별도 배치 불필요
- 신규 페이지/컴포넌트에 텍스트를 추가하면 **항상** 해당 namespace 의 ko/en/ja 3개 파일에 키 추가 후 `t()` 로 참조
- 기존 페이지에 텍스트를 새로 넣을 때도 같은 namespace 파일 안에 추가 (예: `messages/{ko,en,ja}/productDetail.json` 의 `summary.*` 에 새 키 더하기)

## 로컬 캐시 2겹 (데이터 바꿨는데 스토어프론트에 반영 안 될 때)

Medusa 데이터(재고·`manage_inventory`·variant `metadata` 등)를 DB에서 직접 바꿨는데 스토어프론트에 안 뜨면, **캐시가 두 겹**이라서다. 둘 다 비워야 반영된다.

1. **Medusa Redis 응답 캐시** (`@medusajs/caching-redis`, 로컬 `almondyoung-server-redis-1`, 키 프리픽스 `mc:`). 앱이 쓰는 쿼리(`limit`/`offset` 포함) 결과가 통째로 캐싱된다. **주의**: 캐시 키는 쿼리 문자열별이라, `curl`로 단순 쿼리(limit 없이) 때리면 캐시 미스로 최신이 나와 "DB엔 반영됐네" 착각하기 쉽다 — 실제 앱 경로(limit/offset 포함)가 stale 인 것.
2. **Next.js fetch 캐시** (storefront 상품 fetch `revalidate: 3600`). turbopack dev 는 이걸 **메모리**에 들고 있어 서버 재시작 전엔 잘 안 비워진다.

반영 순서 (Medusa 먼저, 그다음 Next):

```bash
# 1) Medusa 응답 캐시 flush (DB에서 재계산하게)
redis-cli -n 0 --scan --pattern 'mc:*' | xargs -r redis-cli -n 0 del

# 2) storefront 해당 상품 캐시 무효화 (handle = 스토어프론트 URL 의 UUID = Medusa handle)
curl -s -X POST http://localhost:8000/api/revalidate \
  -H 'content-type: application/json' \
  -H "x-revalidate-secret: $REVALIDATE_SECRET" \
  -d '{"handle":"<product-handle>"}'
```

`REVALIDATE_SECRET` 은 `.env.local` 참고. 2)로도 안 되면 turbopack in-memory fetch 캐시라 **storefront dev 서버 재시작**(`npm run dev`)이 확실하다. (운영에선 이 revalidate 를 channel-adapter 가 재고 변경 이벤트 때 자동 호출한다 — `src/app/api/revalidate/route.ts` 주석 참고.)

## 경로 Alias

```typescript
"@/*"           → "src/*"
"@components/*" → "src/components/*"
"@lib/*"        → "src/lib/*"
"@hooks/*"      → "src/hooks/*"
"domains/*"     → "src/domains/*"
```

## 성능 최적화 규칙

> 상세 규칙은 Vercel React Best Practices 기반 (`.cursorrules` 참고)

### Bundle Size

- 동적 임포트 사용 (`next/dynamic`)
- named import로 tree-shaking 보장
- 큰 라이브러리 주의: `lodash`, `date-fns`, `lucide-react`

### 비동기 처리

```tsx
// 병렬 실행 가능한 작업은 Promise.all 사용
const [user, posts] = await Promise.all([fetchUser(), fetchPosts()])

// Early return으로 불필요한 작업 방지
if (skip) return { skipped: true }
```

### 루프 최적화

```tsx
// O(n²) 대신 Map 활용으로 O(n)
const reviewsMap = new Map(reviews.map((r) => [r.productId, r]))
products.map((product) => ({
  ...product,
  review: reviewsMap.get(product.id),
}))
```

## 주의사항

1. **shadcn/ui 컴포넌트 소스**(`@/components/ui/`)를 직접 수정하지 마세요. CSS 변경도 금지! 래퍼 컴포넌트를 만드세요.
2. **MedusaUI**를 사용하지 마세요. 항상 shadcn/ui를 사용하세요.
3. **npm**을 사용합니다 (모노레포 통일).
4. **`fetch()`를 직접 호출하지 마세요.** 백엔드 API 요청은 반드시 `api()` 함수(`@/lib/api/api`)를 사용합니다.
5. **`next/link`의 `Link`를 직접 사용하지 마세요.** 내부 링크는 반드시 `LocalizedClientLink`(`@/components/shared/localized-client-link`)를 사용합니다.
6. **날짜 포맷팅 시 `toLocaleDateString`, `Intl.DateTimeFormat`, `date-fns`의 `format()`을 직접 호출하지 마세요.** 반드시 `formatDate`(`@/lib/utils/format-date`)를 사용합니다.
7. **한국어 문자열을 하드코딩하지 마세요.** 사용자에게 노출되는 모든 텍스트(JSX, toast, aria-label, placeholder, zod 에러 메시지 포함)는 `next-intl` 의 `t()` 로 참조하고 `src/i18n/messages/{ko,en,ja}/<namespace>.json` 세 파일에 모두 키를 추가합니다 (namespace 단위로 파일이 분리되어 있음).

## 참고 문서

- `/.cursorrules` - Cursor 에디터 규칙 (동일 규칙 적용)
