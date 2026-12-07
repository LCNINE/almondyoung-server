import { DbService, InjectDb } from '@app/db';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { userServiceSchema, UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { DbTransaction } from 'apps/user-service/src/commons/types';
import { and, desc, eq, gt, lt, or, sql } from 'drizzle-orm';
import { VerifyCodeDto } from '../dto/verify-code.dto';
import { PhoneVerificationException } from '../exceptions/phone-verification.exceptions';
import { SERVED_TENANT_ID } from '../../../tenancy/served-tenant';
import { isSameCode, PHONE_PROOF_TTL_MS, signPhoneProof } from '../phone-proof';

/**
 * 인증을 마친 코드를 같은 화면이 다시 내는 경우(확인 버튼 → 제출)를 받아 주는 시간.
 * 이 안에서는 같은 코드가 다시 통과한다 — 다만 틀린 코드는 처음과 똑같이 시도 횟수를 쓴다.
 */
const REVERIFY_WINDOW_MS = 30 * 60 * 1000;

export interface VerifyCodeResult {
  message: string;
  /** 이 요청이 코드를 맞혔다는 증표. 아이디·비밀번호 찾기가 요구한다. */
  verificationToken: string;
}

/**
 * 사용자가 입력한 인증번호를 검증하는 서비스
 *
 */
@Injectable()
export class VerifyCodeService {
  constructor(
    @InjectDb() private readonly dbService: DbService<UserServiceSchema>,
    // 휴대폰 인증은 쇼핑몰(T) 화면의 일이고 기록도 T 로 남는다 — 같은 번호로 다른 테넌트에서 진행 중인 인증과 엉키지 않게 T 안에서만 찾는다.
    @Inject(SERVED_TENANT_ID) private readonly servedTenantId: string,
    private readonly configService: ConfigService,
  ) {}

  private getClient(tx?: DbTransaction) {
    return tx ?? this.dbService.db;
  }

  async verifyCode(verifyCodeDto: VerifyCodeDto, tx?: DbTransaction): Promise<VerifyCodeResult> {
    const { phoneNumber, code } = verifyCodeDto;
    const table = userServiceSchema.phoneVerifications;
    const client = this.getClient(tx);

    const verification = await this.findLatestVerification(phoneNumber, tx);

    if (!verification) {
      throw new PhoneVerificationException({
        message: '유효한 인증 요청이 없습니다. 인증번호를 다시 요청해주세요',
        errorCode: 'NO_VALID_VERIFICATION',
        httpStatus: HttpStatus.BAD_REQUEST,
      });
    }

    // 비교보다 먼저 시도 한 번을 쓴다. 읽고 → 비교하고 → 쓰면 동시에 들어온 요청이 전부 같은 횟수를 읽는다.
    const [claimed] = await client
      .update(table)
      .set({ attempts: sql`${table.attempts} + 1` })
      .where(and(eq(table.id, verification.id), lt(table.attempts, table.maxAttempts)))
      .returning({ attempts: table.attempts, maxAttempts: table.maxAttempts });

    if (!claimed) {
      throw new PhoneVerificationException({
        message: '인증 시도 횟수를 초과했습니다',
        errorCode: 'MAX_ATTEMPTS_EXCEEDED',
        httpStatus: HttpStatus.BAD_REQUEST,
      });
    }

    if (!isSameCode(verification.code, code)) {
      throw new PhoneVerificationException({
        message: `인증 코드가 일치하지 않습니다 (${claimed.maxAttempts - claimed.attempts}회 남음)`,
        errorCode: 'INVALID_VERIFICATION_CODE',
        httpStatus: HttpStatus.BAD_REQUEST,
      });
    }

    // 맞힌 시도는 횟수에서 뺀다 — 같은 코드를 다시 내는 화면이 한도에 걸리지 않게.
    const verifiedAt = verification.verifiedAt ?? new Date();
    await client
      .update(table)
      .set({ isVerified: true, verifiedAt, attempts: sql`${table.attempts} - 1` })
      .where(eq(table.id, verification.id));

    return {
      message: '인증이 완료되었습니다',
      verificationToken: signPhoneProof(this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'), {
        vid: verification.id,
        phone: phoneNumber,
        tenant: this.servedTenantId,
        exp: verifiedAt.getTime() + PHONE_PROOF_TTL_MS,
      }),
    };
  }

  /**
   * 해당 번호의 가장 최근 발급 건 — 아직 유효한 미인증 건이거나, 방금 인증을 마친 건.
   * 코드 일치 여부와 무관하게 고른다(비교는 시도 횟수를 쓴 뒤에 한다).
   */
  private async findLatestVerification(phoneNumber: string, tx?: DbTransaction) {
    const table = userServiceSchema.phoneVerifications;
    const now = new Date();

    const [verification] = await this.getClient(tx)
      .select()
      .from(table)
      .where(
        and(
          eq(table.tenantId, this.servedTenantId),
          eq(table.phoneNumber, phoneNumber),
          eq(table.isExpired, false),
          or(
            and(eq(table.isVerified, false), gt(table.expiresAt, now)),
            and(eq(table.isVerified, true), gt(table.verifiedAt, new Date(now.getTime() - REVERIFY_WINDOW_MS))),
          ),
        ),
      )
      .orderBy(desc(table.createdAt))
      .limit(1);

    return verification;
  }
}
