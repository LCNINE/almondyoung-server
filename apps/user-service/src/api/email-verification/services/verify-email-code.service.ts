import { DbService, InjectDb } from '@app/db';
import { BadRequestError, NotFoundError } from '@app/shared';
import { Injectable } from '@nestjs/common';
import { userServiceSchema, UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { and, desc, eq, gt, lt, sql } from 'drizzle-orm';
import { isSameCode } from '../../phone-verification/phone-proof';
import { VerifyEmailCodeDto } from '../dto/email-verification.dto';

@Injectable()
export class VerifyEmailCodeService {
  constructor(@InjectDb() private readonly dbService: DbService<UserServiceSchema>) {}

  async verifyCode(userId: string, dto: VerifyEmailCodeDto) {
    const { code } = dto;
    const purpose = dto.purpose ?? 'password_change';
    const table = userServiceSchema.emailVerifications;

    const [user] = await this.dbService.db
      .select({ email: userServiceSchema.users.email, tenantId: userServiceSchema.users.tenantId })
      .from(userServiceSchema.users)
      .where(eq(userServiceSchema.users.id, userId))
      .limit(1);
    if (!user?.email) throw new NotFoundError('등록된 이메일이 없습니다');

    // 해당 이메일/용도의 가장 최근 미검증·미만료 요청
    const [verification] = await this.dbService.db
      .select()
      .from(table)
      .where(
        and(
          // 인증 기록은 계정의 테넌트를 든다 — 같은 이메일의 다른 테넌트 계정이 받은 코드는 이 계정의 것이 아니다(ADR-0056).
          eq(table.tenantId, user.tenantId),
          eq(table.email, user.email),
          eq(table.purpose, purpose),
          eq(table.isVerified, false),
          gt(table.expiresAt, new Date()),
        ),
      )
      .orderBy(desc(table.createdAt))
      .limit(1);

    if (!verification) {
      throw new BadRequestError('인증 요청이 만료되었거나 존재하지 않습니다. 코드를 다시 요청해주세요');
    }
    // 비교보다 먼저 시도 한 번을 쓴다 — 읽고 → 비교하고 → 쓰면 동시에 들어온 요청이 전부 같은 횟수를 읽는다.
    const [claimed] = await this.dbService.db
      .update(table)
      .set({ attempts: sql`${table.attempts} + 1` })
      .where(and(eq(table.id, verification.id), lt(table.attempts, table.maxAttempts)))
      .returning({ attempts: table.attempts, maxAttempts: table.maxAttempts });
    if (!claimed) {
      throw new BadRequestError('인증 시도 횟수를 초과했습니다. 코드를 다시 요청해주세요');
    }

    if (!isSameCode(verification.code, code)) {
      throw new BadRequestError(`인증 코드가 일치하지 않습니다 (${claimed.maxAttempts - claimed.attempts}회 남음)`);
    }

    // 인증 성공
    await this.dbService.db
      .update(table)
      .set({ isVerified: true, verifiedAt: new Date() })
      .where(eq(table.id, verification.id));

    return '인증이 완료되었습니다';
  }
}
