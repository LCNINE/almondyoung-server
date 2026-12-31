import { HttpService } from '@nestjs/axios';
import { NaverAuthService } from './naver-auth.client';
import { NaverBaseClient, NaverMethod, NaverRequestOptions } from './naver-base.client';

/** 토큰을 실어 보내는 네이버 클라이언트의 부모. */
export abstract class NaverApiClient extends NaverBaseClient {
  constructor(
    http: HttpService,
    private readonly authService: NaverAuthService,
    loggerName: string,
  ) {
    super(http, loggerName);
  }

  protected async send<T>(
    method: NaverMethod,
    path: string,
    options: Omit<NaverRequestOptions, 'headers'> = {},
  ): Promise<T> {
    const sendWith = (token: string) =>
      this.request<T>(method, path, { ...options, headers: { Authorization: `Bearer ${token}` } });

    const token = await this.authService.getAccessToken();
    try {
      return await sendWith(token);
    } catch (error) {
      // 401 은 처리되기 전에 거절된 것이라 쓰기도 다시 보낼 수 있다. 토큰을 한 번만 새로 받는다.
      if (!(error instanceof Error && 'status' in error && error.status === 401)) throw error;
      this.authService.invalidate(token);
      return sendWith(await this.authService.getAccessToken());
    }
  }
}
