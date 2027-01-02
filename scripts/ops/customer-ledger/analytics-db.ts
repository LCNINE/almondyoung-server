import postgres from 'postgres';

/**
 * analytics DB 에 붙는다 — 고객 장부 운영 스크립트가 함께 쓴다.
 * `ANALYTICS_DATABASE_URL` 이 있으면 그것을, 없으면 `sst shell` 의 `Resource.Db` 를 쓴다.
 */
export async function connect(): Promise<postgres.Sql> {
  const url = process.env.ANALYTICS_DATABASE_URL;
  if (url) return postgres(url, { max: 1, connect_timeout: 20 });
  try {
    const { Resource } = await import('sst');
    const db: unknown = Reflect.get(Resource, 'Db');
    const conn = (key: string) => (typeof db === 'object' && db !== null ? Reflect.get(db, key) : undefined);
    const host = conn('host');
    const port = conn('port');
    const username = conn('username');
    const password = conn('password');
    if (typeof host === 'string' && typeof username === 'string' && typeof password === 'string') {
      return postgres({ host, port: Number(port), username, password, database: 'analytics', ssl: 'require', max: 1, connect_timeout: 20 });
    }
  } catch {
    // sst shell 밖 — 아래에서 알린다.
  }
  throw new Error('analytics 접속 정보가 없다 — ANALYTICS_DATABASE_URL 이나 sst shell 로 실행할 것');
}
