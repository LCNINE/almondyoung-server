export type TokenUser = { userId?: unknown; name?: unknown; login_id?: unknown; email?: unknown };

/** 토큰의 name 은 user-service 가 싣는 실명이다. 옛 토큰엔 없어 아이디·이메일로 물러선다 */
export function actorNameOf(user: TokenUser | undefined): string | null {
  const label = [user?.name, user?.login_id, user?.email].find(
    (value): value is string => typeof value === 'string' && value.trim().length > 0,
  );

  return label ? label.trim().slice(0, 100) : null;
}
