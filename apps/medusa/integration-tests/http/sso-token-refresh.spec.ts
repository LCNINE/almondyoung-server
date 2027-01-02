import { createServer, type Server } from 'http';
import type { AddressInfo } from 'net';
import { medusaIntegrationTestRunner } from '@medusajs/test-utils';
import { ContainerRegistrationKeys, Modules } from '@medusajs/framework/utils';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import jwt from 'jsonwebtoken';

jest.setTimeout(300 * 1000);

const ISSUER_PORT = 39417;
const ISSUER = `http://127.0.0.1:${ISSUER_PORT}`;
const CLIENT_ID = 'medusa-test';
const TENANT = '1';
const PROVIDER = 'user-service-sso';

const SSO_ENV = {
  AUTH_WEB_URL: 'http://auth.test',
  USER_SERVICE_URL: ISSUER,
  OIDC_ISSUER_URL: ISSUER,
  OIDC_CLIENT_ID: CLIENT_ID,
  OIDC_CLIENT_SECRET: 'test-secret',
  SERVED_TENANT_ID: TENANT,
};
Object.assign(process.env, SSO_ENV);

type TokenPayload = { actor_id: string; auth_provider?: string; auth_identity_id: string };
const payloadOf = (token: string) => jwt.decode(token) as TokenPayload;

/**
 * 쇼핑몰은 SSO 콜백 토큰으로 고객을 만든 뒤 /auth/token/refresh 로 고객 id 가 든 토큰을 다시 받는다.
 * 코어의 refresh 는 토큰에 auth_provider 가 없으면 401 이라, 우리가 발급하는 토큰에 그 값이 있어야 한다.
 */
medusaIntegrationTestRunner({
  inApp: true,
  env: SSO_ENV,
  testSuite: ({ api, getContainer }) => {
    let idp: Server;
    let publishableKey: string;

    beforeAll(async () => {
      const { publicKey, privateKey } = await generateKeyPair('RS256');
      const jwk = { ...(await exportJWK(publicKey)), kid: 'test', alg: 'RS256', use: 'sig' };
      const sign = (claims: Record<string, unknown>) =>
        new SignJWT(claims)
          .setProtectedHeader({ alg: 'RS256', kid: 'test' })
          .setIssuer(ISSUER)
          .setAudience(CLIENT_ID)
          .setSubject('user-1')
          .setIssuedAt()
          .setExpirationTime('15m')
          .sign(privateKey);

      idp = createServer(async (req, res) => {
        res.setHeader('content-type', 'application/json');
        if (req.url === '/.well-known/jwks.json') {
          res.end(JSON.stringify({ keys: [jwk] }));
          return;
        }
        if (req.url === '/oauth/token') {
          res.end(
            JSON.stringify({
              access_token: await sign({ tenant: TENANT }),
              id_token: await sign({ email: 'new@example.com', email_verified: true, name: '신규 고객' }),
              refresh_token: 'refresh-1',
              token_type: 'Bearer',
              expires_in: 900,
            }),
          );
          return;
        }
        res.statusCode = 404;
        res.end('{}');
      });
      await new Promise<void>((resolve) => idp.listen(ISSUER_PORT, '127.0.0.1', resolve));
      expect((idp.address() as AddressInfo).port).toBe(ISSUER_PORT);
    });

    afterAll(() => new Promise((resolve) => idp.close(resolve)));

    beforeEach(async () => {
      const [key] = await getContainer()
        .resolve(Modules.API_KEY)
        .createApiKeys([{ title: 'store', type: 'publishable', created_by: 'test' }]);
      publishableKey = key.token;
    });

    const login = async () => {
      const start = await api.post(`/auth/customer/${PROVIDER}`, { callback_url: 'http://store.test/callback' });
      const state = new URL(start.data.location).searchParams.get('state');
      const res = await api.get(`/auth/customer/${PROVIDER}/callback?code=code-1&state=${state}`);
      return res.data.token as string;
    };

    const refresh = (token: string) =>
      api.post(
        '/auth/token/refresh',
        {},
        { headers: { authorization: `Bearer ${token}` }, validateStatus: () => true },
      );

    const createCustomer = (token: string) =>
      api.post(
        '/store/customers',
        { email: 'new@example.com' },
        { headers: { authorization: `Bearer ${token}`, 'x-publishable-api-key': publishableKey } },
      );

    // 이 수정 전에 발급돼 고객 쿠키에 남아 있는 토큰
    const withoutProvider = (token: string) => {
      const { auth_provider: _dropped, ...payload } = payloadOf(token);
      const { http } = getContainer().resolve(ContainerRegistrationKeys.CONFIG_MODULE).projectConfig;
      return jwt.sign(payload, http.jwtSecret as string);
    };

    it('처음 로그인한 고객은 고객을 만든 뒤 고객 id 가 든 토큰을 받는다', async () => {
      const token = await login();
      expect(payloadOf(token)).toMatchObject({ actor_id: '', auth_provider: PROVIDER });
      const created = await createCustomer(token);

      const res = await refresh(token);

      expect(res.data).toEqual({ token: expect.any(String) });
      expect(res.status).toBe(200);
      expect(payloadOf(res.data.token)).toMatchObject({
        actor_id: created.data.customer.id,
        auth_provider: PROVIDER,
      });
    });

    it('auth_provider 없이 발급된 옛 토큰도 연장된다', async () => {
      const first = await login();
      const created = await createCustomer(first);
      const legacy = withoutProvider(await login());
      expect(payloadOf(legacy)).toMatchObject({ actor_id: created.data.customer.id });

      const res = await refresh(legacy);

      expect(res.data).toEqual({ token: expect.any(String) });
      expect(payloadOf(res.data.token)).toMatchObject({
        actor_id: created.data.customer.id,
        auth_provider: PROVIDER,
      });
    });

    const adminTokenFor = async (appMetadata: Record<string, unknown>, claims: Record<string, unknown> = {}) => {
      const container = getContainer();
      const identity = await container.resolve(Modules.AUTH).createAuthIdentities({
        app_metadata: appMetadata,
        provider_identities: [{ provider: 'my-auth', entity_id: 'admin@example.com' }],
      });
      const { http } = container.resolve(ContainerRegistrationKeys.CONFIG_MODULE).projectConfig;
      return jwt.sign(
        { actor_id: 'user_1', actor_type: 'user', auth_identity_id: identity.id, ...claims },
        http.jwtSecret as string,
      );
    };

    it('관리자 토큰도 연장된다', async () => {
      const res = await refresh(await adminTokenFor({ user_id: 'user_1' }));

      expect(res.status).toBe(200);
      expect(payloadOf(res.data.token)).toMatchObject({ actor_id: 'user_1', auth_provider: 'my-auth' });
    });

    it('저장된 관리자 id 가 없으면 id 가 빈 토큰으로 바꾸지 않고 거절한다', async () => {
      const res = await refresh(await adminTokenFor({}, { auth_provider: 'my-auth' }));

      expect(res.status).toBe(401);
    });

    it('로그인 방식이 둘 이상이면 옛 토큰의 방식을 짐작하지 않고 거절한다', async () => {
      const first = await login();
      await createCustomer(first);
      const legacy = withoutProvider(await login());
      await getContainer()
        .resolve(Modules.AUTH)
        .createProviderIdentities([
          { provider: 'emailpass', entity_id: 'new@example.com', auth_identity_id: payloadOf(legacy).auth_identity_id },
        ]);

      const res = await refresh(legacy);

      expect(res.status).toBe(401);
    });
  },
});
