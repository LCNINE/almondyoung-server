// 미들웨어(Edge)도 import 한다 — next·server-only 를 import 하지 않는다.
// 스토어프론트가 accessToken/refreshToken 을 부모 도메인에 심어 admin 으로도 실려 오므로 이름을 나눈다.
export const ADMIN_ACCESS_TOKEN_COOKIE = 'adminAccessToken';
export const ADMIN_REFRESH_TOKEN_COOKIE = 'adminRefreshToken';
