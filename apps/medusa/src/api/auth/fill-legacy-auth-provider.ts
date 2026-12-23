import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from '@medusajs/framework/http';
import { Modules } from '@medusajs/framework/utils';

/**
 * auth_provider 없이 발급된 옛 고객 토큰의 연장을 살린다. 코어의 /auth/token/refresh 는 그런 토큰을 401 로 거절한다.
 * 로그인 신원에 연결된 방식이 하나일 때만 채운다. 둘 이상이면 어느 것으로 로그인했는지 알 수 없어 거절되게 둔다.
 * 토큰 수명(30일)이 지나 옛 토큰이 모두 만료되면 지워도 된다.
 */
export async function fillLegacyAuthProvider(
  req: AuthenticatedMedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) {
  const context = req.auth_context;

  if (context?.actor_type === 'customer' && context.auth_identity_id && !context.auth_provider) {
    const identities = await req.scope
      .resolve(Modules.AUTH)
      .listProviderIdentities({ auth_identity_id: context.auth_identity_id }, { take: 2 });

    if (identities.length === 1) {
      req.auth_context = { ...context, auth_provider: identities[0].provider };
    }
  }

  next();
}
