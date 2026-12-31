import { Logger } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { naverThrottle } from './naver-throttle';

const DEFAULT_API_ENDPOINT = 'https://api.commerce.naver.com/external/v1';
/** 요청 하나의 상한. axios 기본(0)은 영원히 기다려 폴링 주기가 겹쳐 쌓인다. */
const REQUEST_TIMEOUT_MS = 30_000;
const MAX_RATE_LIMIT_RETRIES = 2;

export type NaverMethod = 'GET' | 'POST' | 'PUT' | 'PATCH';

export interface NaverRequestOptions {
  params?: Record<string, unknown>;
  body?: unknown;
  headers?: Record<string, string>;
  /** 주소 끝의 `/v1` 을 바꾼다. mock 주소에는 버전이 없어 그대로다. */
  version?: 'v2';
}

export const NAVER_TOKEN_PATH = '/oauth2/token';
/**
 * `NAVER_READ_ONLY=true` 에서도 보내는 POST. 네이버는 주문 상세 조회도 POST 라 메서드로는 읽기·쓰기를 못 가른다.
 * 네이버에는 조회 전용 권한이 없어 이 목록이 유일한 차단이다 — 읽기만 하는 주소만 넣는다.
 */
const READ_ONLY_POST_PATHS: ReadonlySet<string> = new Set([
  NAVER_TOKEN_PATH,
  '/pay-order/seller/product-orders/query',
  '/products/search',
]);

/** 네이버 호출의 단일 통로 — 읽기 전용 검사 → 속도 제한 → 전송 → 429 재시도. */
export abstract class NaverBaseClient {
  protected readonly logger: Logger;

  constructor(
    protected readonly http: HttpService,
    loggerName: string,
  ) {
    this.logger = new Logger(loggerName);
  }

  protected get usesMockServer(): boolean {
    return process.env.NAVER_USE_MOCK_SERVER === 'true';
  }

  private get apiBaseUrl(): string {
    if (this.usesMockServer) return `${process.env.ADAPTER_MOCK_BASE_URL || 'http://localhost:3001'}/naver`;
    return process.env.NAVER_API_ENDPOINT || DEFAULT_API_ENDPOINT;
  }

  /** HTTP 오류는 네이버의 code·message 를 메시지에, 원래 `response` 를 속성에 싣고 throw 한다. 응답이 없으면 네이버 장애로 표시한다. */
  protected async request<T>(method: NaverMethod, path: string, options: NaverRequestOptions = {}): Promise<T> {
    if (process.env.NAVER_READ_ONLY === 'true' && method !== 'GET' && !READ_ONLY_POST_PATHS.has(path)) {
      throw new Error(`NAVER_READ_ONLY: ${method} ${path} 차단`);
    }

    const baseUrl = options.version ? this.apiBaseUrl.replace(/\/v1$/, `/${options.version}`) : this.apiBaseUrl;

    for (let attempt = 1; ; attempt++) {
      await naverThrottle.acquire(apiKeyOf(method, path));
      try {
        const response = await firstValueFrom(
          this.http.request<T>({
            method,
            url: `${baseUrl}${path}`,
            params: options.params,
            data: options.body,
            headers: options.headers,
            timeout: REQUEST_TIMEOUT_MS,
          }),
        );
        return response.data;
      } catch (error) {
        const response = responseOf(error);
        if (response?.status === 429 && attempt <= MAX_RATE_LIMIT_RETRIES) {
          await naverThrottle.backoff(attempt);
          continue;
        }
        // axios 오류를 `cause` 로 달지 않는다 — 요청 헤더의 토큰이 로그로 샐 수 있다.
        const failure = new Error(failureMessage(error, response, `${method} ${path}`));
        throw response ? Object.assign(failure, { response, status: response.status }) : markNaverUnavailable(failure);
      }
    }
  }
}

/** 상태 코드만으로는 네이버 전체의 장애인지 알 수 없는 실패에 표시를 단다. */
export function markNaverUnavailable(error: unknown): Error {
  return Object.assign(error instanceof Error ? error : new Error(String(error)), { naverUnavailable: true });
}

/**
 * 네이버 전체가 안 되는 실패인가 — 응답 없음, 토큰 발급 실패, 5xx, 429, 401. 나머지는 그 요청만의 실패다.
 * 상품 API 의 403 은 우리 것이 아닌 상품번호에도 오므로 넣지 않는다 (commerce-api discussions/3880).
 */
export function isNaverUnavailable(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('naverUnavailable' in error) return error.naverUnavailable === true;
  if (!('status' in error) || typeof error.status !== 'number') return false;
  return error.status >= 500 || error.status === 429 || error.status === 401;
}

/** 주소 안의 번호를 지워 같은 API 끼리 한도를 나눠 쓴다. */
function apiKeyOf(method: NaverMethod, path: string): string {
  return `${method} ${path.replace(/\/\d[^/]*(?=\/|$)/g, '/:id')}`;
}

interface NaverErrorResponse {
  status: number;
  data?: unknown;
}

function responseOf(error: unknown): NaverErrorResponse | undefined {
  if (typeof error !== 'object' || error === null || !('response' in error)) return undefined;
  const { response } = error;
  if (typeof response !== 'object' || response === null || !('status' in response)) return undefined;
  if (typeof response.status !== 'number') return undefined;
  return { status: response.status, ...('data' in response ? { data: response.data } : {}) };
}

/** `traceId` 는 네이버에 문의할 때 필요하다. */
function failureMessage(error: unknown, response: NaverErrorResponse | undefined, call: string): string {
  if (!response) return `네이버 네트워크: ${call} — ${error instanceof Error ? error.message : String(error)}`;
  const body = typeof response.data === 'object' && response.data !== null ? response.data : {};
  const detail = ['code', 'message', 'traceId']
    .map((key) => Object.entries(body).find(([name]) => name === key)?.[1])
    .filter((value) => typeof value === 'string')
    .join(' ');
  return `네이버 ${response.status}: ${call}${detail ? ` — ${detail}` : ''}`;
}
