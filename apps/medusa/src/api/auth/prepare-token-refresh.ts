import type { AuthenticatedMedusaRequest, MedusaNextFunction, MedusaResponse } from '@medusajs/framework/http';
import { MedusaError, Modules } from '@medusajs/framework/utils';

/**
 * 코어의 /auth/token/refresh 앞에서 두 가지를 맞춘다.
 *
 * 1. auth_provider 없이 발급된 옛 토큰: 코어가 401 로 거절하므로 로그인 신원에 연결된 방식을 채운다. 방식이 둘 이상이면
 *    어느 것으로 로그인했는지 알 수 없어 거절되게 둔다. 토큰 수명(30일)이 지나 옛 토큰이 모두 만료되면 지워도 된다.
 * 2. 코어는 새 토큰의 actor id 를 저장된 신원에서만 읽는다. my-auth 관리자는 저장된 id 없이도 로그인되므로, 그대로 연장하면
 *    id 가 빈 토큰으로 바뀌어 권한을 잃는다. 이때는 거절해 쓰던 토큰을 계속 쓰게 한다.
 */
export async function prepareTokenRefresh(
  req: AuthenticatedMedusaRequest,
  _res: MedusaResponse,
  next: MedusaNextFunction,
) {
  const context = req.auth_context;

  if (!context?.auth_identity_id) {
    return next();
  }

  const identity = await req.scope
    .resolve(Modules.AUTH)
    .retrieveAuthIdentity(context.auth_identity_id, { relations: ['provider_identities'] });

  if (context.actor_id && !identity.app_metadata?.[`${context.actor_type}_id`]) {
    return next(new MedusaError(MedusaError.Types.UNAUTHORIZED, 'The actor is not stored on the auth identity'));
  }

  const providers = identity.provider_identities ?? [];
  if (!context.auth_provider && providers.length === 1) {
    req.auth_context = { ...context, auth_provider: providers[0].provider };
  }

  next();
}
