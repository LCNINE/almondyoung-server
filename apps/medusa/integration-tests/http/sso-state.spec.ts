import { medusaIntegrationTestRunner } from '@medusajs/test-utils';

jest.setTimeout(300 * 1000);

const SSO_ENV = {
  AUTH_WEB_URL: 'http://auth.test',
  USER_SERVICE_URL: 'http://user-service.test',
  OIDC_CLIENT_ID: 'medusa-test',
  OIDC_CLIENT_SECRET: 'test-secret',
};
Object.assign(process.env, SSO_ENV);

/**
 * SSO 로그인은 시작할 때 state 를 auth 모듈의 저장소에 넣는다. 그 저장소가 어느 캐시 모듈인지는 Medusa 가 정하고
 * (2.24 부터 caching), medusa-config.js 의 auth `dependencies` 가 그 모듈을 넘겨야 한다. 빠지면 로그인 시작이 실패한다.
 */
medusaIntegrationTestRunner({
  inApp: true,
  env: SSO_ENV,
  testSuite: ({ api }) => {
    describe('POST /auth/customer/user-service-sso', () => {
      it('state 를 저장하고 인증 서버 주소를 돌려준다', async () => {
        const res = await api.post(
          '/auth/customer/user-service-sso',
          { callback_url: 'http://store.test/callback' },
          { validateStatus: () => true },
        );
        expect(res.data).toEqual({ location: expect.stringContaining('http://auth.test/oauth/authorize?') });
        expect(res.status).toBe(200);
        expect(new URL(res.data.location).searchParams.get('state')).toBeTruthy();
      });
    });
  },
});
