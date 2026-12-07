import { authEnv } from "./env"

/**
 * refreshToken 쿠키의 공통 속성. 로그인 때(`parent-cookies.ts`)와 같은 값이어야 한다 —
 * 갱신할 때 속성을 빼고 다시 쓰면, 로그인 때 HttpOnly 였던 쿠키가 첫 갱신 뒤부터 스크립트에서 읽힌다.
 *
 * accessToken 은 여기서 다루지 않는다: 브라우저에서 user-service 를 직접 부르는 코드
 * (`lib/api/users/wishlist/client.ts`)가 그 쿠키를 읽는다.
 */
export const refreshTokenCookieAttributes = () => ({
  httpOnly: true,
  secure: authEnv.parentCookieSecure,
  sameSite: authEnv.parentCookieSameSite,
})
