import 'server-only';

/** `/dev` 화면과 `/api/dev` 는 로컬 개발 서버에서만 연다. 배포 빌드에서는 없는 경로다. */
export function devToolsEnabled(): boolean {
  return process.env.NODE_ENV !== 'production';
}

export function devToolsNotFound(): Response | null {
  return devToolsEnabled() ? null : new Response(null, { status: 404 });
}
