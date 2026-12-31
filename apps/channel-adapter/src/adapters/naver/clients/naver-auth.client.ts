import { Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import * as bcrypt from 'bcrypt';
import { markNaverUnavailable, NAVER_TOKEN_PATH, NaverBaseClient } from './naver-base.client';

interface NaverTokenResponse {
  access_token: string;
  /** 초. 토큰은 3시간 유효하다 (commerce-api discussions/1418). */
  expires_in: number;
}

/** 만료 30분 안쪽이면 네이버가 새 토큰을 준다(그 전에는 같은 토큰을 돌려준다). 그 구간에서 미리 갈아 둔다. */
const REFRESH_BEFORE_EXPIRY_MS = 10 * 60 * 1000;
/** 네이버 애플리케이션 시크릿은 bcrypt salt 모양이다. */
const BCRYPT_SALT = /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{22}/;

@Injectable()
export class NaverAuthService extends NaverBaseClient {
  private cached: { token: string; refreshAt: number } | null = null;
  private pending: Promise<string> | null = null;

  constructor(http: HttpService) {
    super(http, NaverAuthService.name);
  }

  /** 유효한 토큰을 돌려준다. 동시에 불러도 발급은 한 번만 한다. */
  async getAccessToken(): Promise<string> {
    if (this.cached && Date.now() < this.cached.refreshAt) return this.cached.token;
    this.pending ??= this.issue()
      .catch((error: unknown) => {
        // 토큰이 없으면 어느 호출도 못 한다 — 이유가 무엇이든 그 요청만의 실패가 아니다.
        throw markNaverUnavailable(error);
      })
      .finally(() => {
        this.pending = null;
      });
    return this.pending;
  }

  /** 네이버가 거절한 토큰을 버린다. 그새 새로 받은 토큰은 건드리지 않는다. */
  invalidate(token: string): void {
    if (this.cached?.token === token) this.cached = null;
  }

  private async issue(): Promise<string> {
    const clientId = process.env.NAVER_CLIENT_ID ?? '';
    const timestamp = Date.now().toString();
    const hashed = bcrypt.hashSync(`${clientId}_${timestamp}`, this.salt());
    const issued = await this.request<NaverTokenResponse>('POST', NAVER_TOKEN_PATH, {
      body: new URLSearchParams([
        ['grant_type', 'client_credentials'],
        ['client_id', clientId],
        ['timestamp', timestamp],
        ['client_secret_sign', Buffer.from(hashed, 'utf-8').toString('base64')],
        ['type', 'SELF'],
      ]),
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    });
    this.cached = {
      token: issued.access_token,
      refreshAt: Date.now() + issued.expires_in * 1000 - REFRESH_BEFORE_EXPIRY_MS,
    };
    return issued.access_token;
  }

  private salt(): string {
    const secret = process.env.NAVER_CLIENT_SECRET ?? '';
    if (BCRYPT_SALT.test(secret)) return secret;
    if (this.usesMockServer) return bcrypt.genSaltSync(4);
    throw new Error(
      'NAVER_CLIENT_SECRET 이 없거나 네이버 애플리케이션 시크릿 모양이 아니다 — 자리표시 값인지 확인한다',
    );
  }
}
