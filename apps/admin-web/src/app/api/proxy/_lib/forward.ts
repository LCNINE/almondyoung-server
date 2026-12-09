// `next/server` 는 **타입으로만** 가져온다. 값으로 가져오면 이 모듈이 런타임에 next 를
// 요구하는데, CI 는 루트 `npm ci` 만 돌려 `apps/admin-web/node_modules` 를 깔지 않는다
// → `forward.spec.ts` 가 `Cannot find module 'next/server'` 로 죽는다(로컬은 설치돼 있어 통과).
// 반환은 웹 표준 `Response` 로 충분하다 — Next 의 응답 타입은 그 하위 타입이고 이 파일은
// `Response` 에 없는 기능을 쓰지 않으며, App Router 라우트 핸들러는 `Response` 반환을 받는다.
import type { NextRequest } from 'next/server';
import {
  ADMIN_ACCESS_TOKEN_COOKIE,
  ADMIN_REFRESH_TOKEN_COOKIE,
} from '@/lib/auth/session-cookie-names';

const FORWARDED_REQUEST_HEADERS = [
  'x-request-id',
  'accept',
  'accept-language',
  'user-agent',
  'idempotency-key',
  // 개인정보 [보기]·내보내기 사유 — 백엔드가 권한·기록을 다시 판정한다.
  'x-pii-reveal',
  'x-pii-export-reason',
] as const;

const DEFAULT_TIMEOUT_MS = 30_000;

/** 백엔드가 개인정보 표시 제한을 알리는 응답 헤더 — 화면이 «가림»을 구분하려면 그대로 넘겨야 한다. */
const PII_RESPONSE_HEADERS = [
  'x-pii-masked',
  'x-pii-mask-reason',
  'x-pii-redacted',
  'x-pii-revealable',
] as const;

// OpenNext 는 자기 바이너리 목록에 없는 content-type 본문을 UTF-8 문자열로 바꿔 Lambda 응답에 싣는다.
// GLB 가 그 목록에 없어 바이트가 깨졌다(model-viewer 가 못 읽음) — 목록에 있는 octet-stream 으로 보낸다
const OPENNEXT_UNLISTED_BINARY_TYPES = new Set(['model/gltf-binary']);

function responseContentType(upstream: Response): string {
  const type = upstream.headers.get('Content-Type') ?? 'application/json';

  return OPENNEXT_UNLISTED_BINARY_TYPES.has(
    type.split(';')[0].trim().toLowerCase()
  )
    ? 'application/octet-stream'
    : type;
}

const IPV4 = /^(\d{1,3})(\.\d{1,3}){3}$/;
const IPV6 = /^[0-9a-fA-F:]+$/;

/**
 * 직원 단말 주소. X-Forwarded-For 는 신뢰 프록시마다 오른쪽에 한 주소를 덧붙이므로, 신뢰 프록시 수(N, 기본 1)만큼
 * 오른쪽에서 센 N번째 주소가 그 프록시가 본 연결 주소다(그보다 왼쪽은 요청자가 꾸밀 수 있다).
 * 원본 사슬도 함께 넘겨 사후에 다시 판단할 수 있게 한다.
 */
export function staffClientHeaders(
  request: NextRequest
): Record<string, string> {
  const chain = request.headers.get('x-forwarded-for');
  if (!chain) return {};
  const configured = Number.parseInt(
    process.env.ADMIN_WEB_TRUSTED_PROXY_HOPS ?? '1',
    10
  );
  const trustedProxies =
    Number.isInteger(configured) && configured > 0 ? configured : 1;
  const addresses = chain
    .split(',')
    .map((part) => part.trim())
    .filter(Boolean);
  const candidate = addresses[addresses.length - trustedProxies];
  const valid =
    candidate !== undefined &&
    (IPV4.test(candidate) || (candidate.includes(':') && IPV6.test(candidate)));
  return {
    'x-staff-forwarded-for': chain.slice(0, 500),
    ...(valid ? { 'x-staff-client-ip': candidate } : {}),
  };
}

export interface ForwardOptions {
  extraHeaders?: Record<string, string>;
  timeoutMs?: number;
  // Medusa 등 자체 인증을 쓰는 업스트림은 false 로 끈다. 기본값은 true.
  forwardAuthCookie?: boolean;
  /**
   * 업스트림의 3xx 를 따라가지 않고 브라우저에 그대로 넘긴다. 기본(follow)은
   * 리다이렉트 대상 본문을 이 라우트(Lambda)가 통째로 나르는데, file-service 의
   * /files/public/:id 처럼 S3 로 302 하는 응답은 큰 이미지에서 Lambda 응답 상한에
   * 걸려 502 가 난다. 브라우저가 직접 따라가게 하면 크기 제한이 없다.
   */
  passThroughRedirects?: boolean;
  /**
   * 업스트림 본문을 버퍼링하지 않고 그대로 흘려보낸다 (SSE·긴 스트림용).
   *
   * 기본 경로는 `arrayBuffer()` 로 통째로 읽고 나서야 응답을 만든다 — 그러면
   * text/event-stream 이 전부 끝난 뒤 한 덩어리로 도착해 스트리밍이 의미를 잃는다.
   * 이 모드에서는 타임아웃이 응답 헤더까지만 적용되고, 브라우저가 끊으면
   * 업스트림 연결도 같이 끊는다.
   */
  streaming?: boolean;
}

export async function forwardRequest(
  request: NextRequest,
  targetBaseUrl: string,
  path: string[],
  options: ForwardOptions = {}
): Promise<Response> {
  const {
    extraHeaders,
    timeoutMs = DEFAULT_TIMEOUT_MS,
    forwardAuthCookie = true,
    passThroughRedirects = false,
    streaming = false,
  } = options;

  const targetPath = path.join('/');
  const search = request.nextUrl.search;
  const url = `${targetBaseUrl}/${targetPath}${search}`;

  const hasBody = !['GET', 'HEAD'].includes(request.method);
  const rawBody = hasBody ? await request.arrayBuffer() : undefined;
  // 삭제할때 body값이 빈값으로되면 에러남
  const body = rawBody && rawBody.byteLength > 0 ? rawBody : undefined;

  const headers = new Headers();

  if (body) {
    headers.set(
      'Content-Type',
      request.headers.get('Content-Type') ?? 'application/json'
    );
  }

  for (const name of FORWARDED_REQUEST_HEADERS) {
    const value = request.headers.get(name);
    if (value) headers.set(name, value);
  }

  if (forwardAuthCookie) {
    // 우리 서비스에만 — 자체 인증을 쓰는 업스트림(Medusa)에는 보내지 않는다.
    for (const [name, value] of Object.entries(staffClientHeaders(request))) {
      headers.set(name, value);
    }
    const accessToken =
      request.cookies.get(ADMIN_ACCESS_TOKEN_COOKIE)?.value ?? '';
    const refreshToken =
      request.cookies.get(ADMIN_REFRESH_TOKEN_COOKIE)?.value ?? '';
    headers.set(
      'Cookie',
      `accessToken=${accessToken}; refreshToken=${refreshToken}`
    );
  }

  if (extraHeaders) {
    for (const [name, value] of Object.entries(extraHeaders)) {
      headers.set(name, value);
    }
  }

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  // 브라우저가 끊으면(Esc·탭 닫기) 업스트림도 끊는다. 스트리밍은 응답이 오래 살아 있어서
  // 이걸 안 엮으면 사용자가 나간 뒤에도 도구가 계속 실행된다.
  //
  // 본문을 읽는 동안 이미 끊겼을 수 있으므로 현재 상태부터 본다 — 리스너만 달면
  // 그 abort 는 이미 지나가서 업스트림 호출이 그대로 나간다.
  if (streaming) {
    if (request.signal.aborted) controller.abort();
    else
      request.signal.addEventListener('abort', () => controller.abort(), {
        once: true,
      });
  }

  let upstream: Response;
  try {
    upstream = await fetch(url, {
      method: request.method,
      headers,
      body: body ? body : undefined,
      signal: controller.signal,
      redirect: passThroughRedirects ? 'manual' : 'follow',
    });
  } catch (error) {
    if (controller.signal.aborted) {
      return new Response(
        JSON.stringify({
          message: `Upstream request timed out after ${timeoutMs}ms`,
        }),
        { status: 504, headers: { 'Content-Type': 'application/json' } }
      );
    }
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  // 204 No Content는 body가 없어야 함
  if (upstream.status === 204) {
    return new Response(null, { status: 204 });
  }

  const location = upstream.headers.get('Location');
  if (
    passThroughRedirects &&
    upstream.status >= 300 &&
    upstream.status < 400 &&
    location
  ) {
    return new Response(null, {
      status: upstream.status,
      headers: { Location: location },
    });
  }

  if (streaming) {
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        'Content-Type':
          upstream.headers.get('Content-Type') ?? 'application/octet-stream',
        'Cache-Control': 'no-cache, no-transform',
        // 프록시가 버퍼링하면 스트리밍이 의미를 잃는다.
        'X-Accel-Buffering': 'no',
      },
    });
  }

  const data = await upstream.arrayBuffer();

  const responseHeaders: Record<string, string> = {
    'Content-Type': responseContentType(upstream),
  };
  const cacheControl = upstream.headers.get('Cache-Control');
  if (
    cacheControl
      ?.split(',')
      .some((directive) => directive.trim().toLowerCase() === 'no-store')
  ) {
    responseHeaders['Cache-Control'] = 'no-store';
  }

  for (const name of PII_RESPONSE_HEADERS) {
    const value = upstream.headers.get(name);
    if (value) responseHeaders[name] = value;
  }

  return new Response(data, {
    status: upstream.status,
    headers: responseHeaders,
  });
}
