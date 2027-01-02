import type { AuthIdentityDTO } from '@medusajs/framework/types';
import jwt from 'jsonwebtoken';
import { generateJwtTokenForAuthIdentity } from '../generate-jwt-token';

const identity: AuthIdentityDTO = { id: 'authid_1', app_metadata: { customer_id: 'cus_1', user_id: 'user_1' } };

const payloadFor = (actorType: string, authProvider: string) =>
  jwt.decode(
    generateJwtTokenForAuthIdentity(
      { authIdentity: identity, actorType, authProvider },
      { secret: 'secret', expiresIn: '1h' },
    ),
  ) as jwt.JwtPayload;

describe('generateJwtTokenForAuthIdentity', () => {
  it('고객 토큰에는 로그인 방식을 넣어 연장할 수 있게 한다', () => {
    expect(payloadFor('customer', 'user-service-sso')).toMatchObject({
      actor_id: 'cus_1',
      auth_provider: 'user-service-sso',
    });
  });

  it('관리자 토큰에도 로그인 방식을 넣어 연장할 수 있게 한다', () => {
    expect(payloadFor('user', 'my-auth')).toMatchObject({ actor_id: 'user_1', auth_provider: 'my-auth' });
  });
});
