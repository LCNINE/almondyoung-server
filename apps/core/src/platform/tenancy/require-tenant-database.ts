import { ForbiddenException } from '@nestjs/common';

/**
 * 요청의 테넌트가 정해져 있고, 지금 쓰는 DB 가 그 테넌트의 것인지 확인한다. 테넌트를 기록에 남기거나 개인정보·주문 명령을
 * 다루는 경로가 DB 에 닿기 전에 부른다.
 *
 * 키가 undefined 인 것은 DB 라우터가 없을 때뿐이다 — 전환 모드 warn 의 core 는 단일 DB 라 대조할 키가 없다
 * (`coreTenantDbRouter`). 그때도 테넌트를 모르면 거절하고, 기본 테넌트로 채우지 않는다. reject 에서는 라우터가 언제나 있어
 * 맥락이 없으면 키를 읽을 때 던진다.
 */
export function requireTenantDatabase(
  db: { currentDatabaseKey(): string | undefined },
  tenantId: string | undefined,
): string {
  if (!tenantId) throw new ForbiddenException('Tenant database is required');

  const databaseKey = db.currentDatabaseKey();
  if (databaseKey !== undefined && databaseKey !== tenantId) {
    throw new ForbiddenException('Tenant database is required');
  }

  return tenantId;
}
