import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * 인증번호를 맞힌 요청자에게 주는 증표. 찾기 API 는 «그 번호가 인증됨» 이 아니라 «이 증표를 든 요청» 을 본다 —
 * 인증 기록은 번호만 알면 누구나 가리킬 수 있지만 증표는 코드를 넣은 쪽만 받는다.
 *
 * 서명만 하고 저장하지 않는다. 한 번 쓰면 끝나는 것은 인증 기록 행(`vid`)의 상태로 판정한다.
 */
export interface PhoneProof {
  /** 인증 기록 행 id */
  vid: number;
  phone: string;
  tenant: string;
  /** 만료 시각(ms) */
  exp: number;
}

/** 인증 뒤 증표가 유효한 시간. 아이디 찾기 → 계정 고르기 → 재설정 토큰 발급까지를 덮는다. */
export const PHONE_PROOF_TTL_MS = 10 * 60 * 1000;

const CONTEXT = 'phone-proof.v1';

function signatureOf(secret: string, body: string): Buffer {
  return createHmac('sha256', secret).update(`${CONTEXT}.${body}`).digest();
}

export function signPhoneProof(secret: string, proof: PhoneProof): string {
  const body = Buffer.from(JSON.stringify(proof)).toString('base64url');
  return `${body}.${signatureOf(secret, body).toString('base64url')}`;
}

/** 서명이 맞고 만료 전인 증표만 돌려준다. 그 밖은 전부 null. */
export function readPhoneProof(secret: string, token: string, now: number = Date.now()): PhoneProof | null {
  const [body, signature, ...rest] = token.split('.');
  if (!body || !signature || rest.length > 0) return null;

  const given = Buffer.from(signature, 'base64url');
  const expected = signatureOf(secret, body);
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  } catch {
    return null;
  }
  if (!isPhoneProof(parsed) || parsed.exp <= now) return null;
  return parsed;
}

function isPhoneProof(value: unknown): value is PhoneProof {
  if (typeof value !== 'object' || value === null) return false;
  const { vid, phone, tenant, exp } = value as Record<string, unknown>;
  return (
    typeof vid === 'number' &&
    Number.isInteger(vid) &&
    typeof phone === 'string' &&
    typeof tenant === 'string' &&
    typeof exp === 'number'
  );
}

/** 코드 비교 — 길이가 달라도 걸리는 시간이 같게. */
export function isSameCode(a: string, b: string): boolean {
  const left = createHmac('sha256', CONTEXT).update(a).digest();
  const right = createHmac('sha256', CONTEXT).update(b).digest();
  return timingSafeEqual(left, right);
}
