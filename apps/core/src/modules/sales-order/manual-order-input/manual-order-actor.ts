export type TokenUser = { userId?: unknown; name?: unknown; login_id?: unknown; email?: unknown };

/** 화면에 보여 줄 이름만 남긴다. 옛 토큰의 로그인 ID·이메일은 표시 이름으로 쓰지 않는다. */
export function safeActorDisplayName(value: unknown): string | null {
  if (typeof value !== 'string') return null;

  const name = value.trim();
  if (!name || name.includes('@') || /^[0-9a-f]{8}-[0-9a-f-]{27,}$/i.test(name)) return null;

  return name.slice(0, 100);
}

export function actorNameOf(user: TokenUser | undefined): string | null {
  return safeActorDisplayName(user?.name);
}
