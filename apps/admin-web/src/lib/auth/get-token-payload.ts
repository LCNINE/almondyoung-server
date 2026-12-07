import { ADMIN_ACCESS_TOKEN_COOKIE } from '@/lib/auth/session-cookie-names';
import { cookies } from 'next/headers';
import { createRemoteJWKSet, jwtVerify } from 'jose';

export interface TokenPayload {
  sub: string;
  roles: string[];
  email: string;
  login_id: string;
  must_change_password: boolean;
  /** 토큰 테넌트. `tenant` 클레임 전에 나간 토큰에는 없다. */
  tenant?: string;
}

const OAUTH_JWKS_URL = process.env.OAUTH_JWKS_URL;
const OAUTH_ISSUER_URL = process.env.OAUTH_ISSUER_URL;
const OIDC_CLIENT_ID = process.env.OIDC_CLIENT_ID;

const JWKS = OAUTH_JWKS_URL ? createRemoteJWKSet(new URL(OAUTH_JWKS_URL)) : null;

/**
 * 자체 도메인 accessToken 쿠키를 읽어 RS256 으로 서명 검증한 뒤 payload 반환.
 * user-service /oauth/token 이 access_token 에 sub/email/login_id/roles 를 함께 박으므로
 * RBAC 게이팅 (route-guard.tsx 등) 에서 추가 호출 없이 사용할 수 있다.
 */
export async function getTokenPayload(): Promise<TokenPayload | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(ADMIN_ACCESS_TOKEN_COOKIE)?.value;

  if (!token) return null;
  return verifyAccessToken(token);
}

/** access token 문자열을 RS256 으로 검증해 payload 를 돌려준다(실패하면 null). */
export async function verifyAccessToken(token: string): Promise<TokenPayload | null> {
  if (!JWKS || !OAUTH_ISSUER_URL || !OIDC_CLIENT_ID) {
    throw new Error('OIDC env (OAUTH_JWKS_URL, OAUTH_ISSUER_URL, OIDC_CLIENT_ID) not configured');
  }

  try {
    const { payload } = await jwtVerify(token, JWKS, {
      issuer: OAUTH_ISSUER_URL,
      audience: OIDC_CLIENT_ID,
      algorithms: ['RS256'],
    });

    return {
      sub: payload.sub as string,
      roles: (payload.roles as string[]) ?? [],
      email: (payload.email as string) ?? '',
      login_id: (payload.login_id as string) ?? '',
      must_change_password: (payload.must_change_password as boolean) ?? false,
      tenant: typeof payload.tenant === 'string' && payload.tenant !== '' ? payload.tenant : undefined,
    };
  } catch {
    return null;
  }
}
