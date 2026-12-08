import { getCookieOptions } from './cookies';

describe('세션 쿠키 옵션', () => {
  it('https 로 서비스하는 배포에서는 Secure 다', () => {
    const options = getCookieOptions({ isRailway: false, isProd: true, corsOrigin: 'https://auth.example.com' });

    expect(options).toMatchObject({ httpOnly: true, secure: true, sameSite: 'lax', domain: '.auth.example.com' });
  });

  it('로컬 http 개발에서는 Secure 가 아니다 — Secure 면 쿠키가 실리지 않는다', () => {
    expect(getCookieOptions({ isRailway: false, isProd: false, corsOrigin: 'http://localhost:8001' }).secure).toBe(
      false,
    );
    expect(getCookieOptions({ isRailway: false, isProd: true, corsOrigin: 'http://localhost:8001' }).secure).toBe(
      false,
    );
  });
});
