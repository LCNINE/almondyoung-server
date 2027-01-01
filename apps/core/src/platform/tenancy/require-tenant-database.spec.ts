import { ForbiddenException } from '@nestjs/common';
import { requireTenantDatabase } from './require-tenant-database';

const db = (key: string | undefined) => ({ currentDatabaseKey: jest.fn(() => key) });

describe('requireTenantDatabase', () => {
  it('라우터가 고른 DB 가 요청 테넌트의 것이면 통과한다', () => {
    expect(requireTenantDatabase(db('acme'), 'acme')).toBe('acme');
  });

  it('다른 테넌트의 DB 면 거절한다', () => {
    expect(() => requireTenantDatabase(db('other'), 'acme')).toThrow(ForbiddenException);
  });

  it('라우터가 없는 단일 DB 에서도 요청 테넌트를 알면 통과한다', () => {
    expect(requireTenantDatabase(db(undefined), 'acme')).toBe('acme');
  });

  it.each(['acme', undefined])('요청 테넌트를 모르면 DB 키(%s)와 상관없이 거절한다', (key) => {
    expect(() => requireTenantDatabase(db(key), undefined)).toThrow(ForbiddenException);
  });

  it('맥락이 없어 라우터가 던지면 그 오류를 삼키지 않는다', () => {
    const missing = {
      currentDatabaseKey: () => {
        throw new Error('no tenant context');
      },
    };

    expect(() => requireTenantDatabase(missing, 'acme')).toThrow('no tenant context');
  });
});
