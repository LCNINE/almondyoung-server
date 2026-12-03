import { DbService, InjectDb } from '@app/db';
import { Inject, Injectable } from '@nestjs/common';
import { type UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { and, eq, inArray } from 'drizzle-orm';
import * as schema from '../../../../database/drizzle/schema';
import { SERVED_TENANT_ID } from '../../../tenancy/served-tenant';

export type BatchUser = {
  id: string;
  username: string | null;
  loginId: string | null;
  email: string | null;
  phoneNumber: string | null;
};

/** 관리자 화면이 한 페이지의 회원을 한 번에 그리도록, 고른 회원의 이름·아이디·연락처만 읽는다 */
@Injectable()
export class UsersBatchReader {
  constructor(
    @InjectDb()
    private readonly dbService: DbService<UserServiceSchema>,
    @Inject(SERVED_TENANT_ID) private readonly servedTenantId: string,
  ) {}

  async byIds(ids: string[]): Promise<BatchUser[]> {
    const u = schema.users;

    return this.dbService.db
      .select({
        id: u.id,
        username: u.username,
        loginId: u.loginId,
        email: u.email,
        phoneNumber: schema.profiles.phoneNumber,
      })
      .from(u)
      .leftJoin(schema.profiles, eq(schema.profiles.userId, u.id))
      .where(and(inArray(u.id, [...new Set(ids)]), eq(u.tenantId, this.servedTenantId)));
  }
}
