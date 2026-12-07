import { randomInt } from 'node:crypto';
import { DbService, InjectDb } from '@app/db';
import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { userServiceSchema, UserServiceSchema } from 'apps/user-service/database/drizzle/schema';
import { DbTransaction } from 'apps/user-service/src/commons/types';
import { and, eq, gt } from 'drizzle-orm';
import { isKoreanMobileNumber } from 'apps/user-service/src/commons/utils/phone-number';
import { SendVerificationCodeDto } from '../dto/phone-verification.dto';
import { PhoneVerificationException } from '../exceptions/phone-verification.exceptions';
import { ExpireExistingCodesService } from './expire-existing-codes';
import { SmsSenderService } from './sms-sender.service';
import { SERVED_TENANT_ID } from '../../../tenancy/served-tenant';

/**
 * 발송 제한은 **전화번호 기준**으로, 문자와 카카오톡을 각각 따로 센다.
 *
 * 컨트롤러의 ThrottlerGuard 는 `req.ip` 로 세는데, 이 API 를 부르는 건 브라우저가 아니라
 * auth-web / storefront 의 서버(Lambda)다. 그래서 user-service 에는 최종 사용자 IP 가 아니라
 * 호출한 서버의 IP 몇 개만 도착하고, "1인당 3회" 가 "여러 사용자가 3회를 나눠 쓰는" 상태가 된다
 * (아이디·비밀번호 찾기에서 인증문자가 안 온다는 CS 의 원인). 프록시 뒤에서도 정확한 기준은 번호다.
 */
const RESEND_WINDOW_MS = 60 * 1000;
const RESEND_LIMIT = 3;
/**
 * 번호 하나가 하루에 받을 수 있는 인증번호 수(채널 합산). 발급 한 건마다 코드를 몇 번 넣어 볼 수 있으므로,
 * 분당 한도만 있으면 하루 동안 넣어 볼 수 있는 횟수가 코드 자릿수에 견줄 만큼 커진다.
 */
const DAILY_WINDOW_MS = 24 * 60 * 60 * 1000;
const DAILY_LIMIT = 10;

@Injectable()
export class SendMessageService {
  constructor(
    @InjectDb() private readonly dbService: DbService<UserServiceSchema>,

    private readonly expireExistingCodesService: ExpireExistingCodesService,
    private readonly smsSender: SmsSenderService,
    // 인증번호를 묻는 화면(가입·아이디/비밀번호 찾기·PIN 재설정)은 이 앱이 섬기는 테넌트 쇼핑몰의 것이다.
    @Inject(SERVED_TENANT_ID) private readonly servedTenantId: string,
  ) {}

  private async inTx<T>(fn: (tx: DbTransaction) => Promise<T>, tx?: DbTransaction) {
    return tx ? fn(tx) : this.dbService.db.transaction(fn);
  }

  async sendVerificationCode(sendVerificationCodeDto: SendVerificationCodeDto, tx?: DbTransaction) {
    const { phoneNumber, purpose, channel } = sendVerificationCodeDto;
    const _purpose = purpose ?? 'phone_verify';
    const _channel = channel ?? 'SMS';

    return this.inTx(async (trx) => {
      // 0. 이 번호·채널로 최근 1분 내 발송 횟수 확인 (IP 가 아니라 번호 기준 — 위 주석 참고). 테넌트를 가리지 않는다 —
      //    받는 휴대폰은 하나라, 문자 폭탄 방어는 번호 단위여야 한다(코드 조회·만료는 테넌트 안이다).
      const recentSends = await trx
        .select({ id: userServiceSchema.phoneVerifications.id })
        .from(userServiceSchema.phoneVerifications)
        .where(
          and(
            eq(userServiceSchema.phoneVerifications.phoneNumber, phoneNumber),
            eq(userServiceSchema.phoneVerifications.channel, _channel),
            gt(userServiceSchema.phoneVerifications.createdAt, new Date(Date.now() - RESEND_WINDOW_MS)),
          ),
        )
        .limit(RESEND_LIMIT);

      if (recentSends.length >= RESEND_LIMIT) {
        throw new PhoneVerificationException({
          message: '인증번호 요청이 너무 잦습니다. 잠시 후 다시 시도해 주세요.',
          errorCode: 'RESEND_LIMIT_EXCEEDED',
          httpStatus: HttpStatus.TOO_MANY_REQUESTS,
        });
      }

      // 0-1. 이 번호의 하루 발급 수(채널 합산). 기록은 만료 뒤 24시간 넘게 남으므로(정리 크론) 이 창을 셀 수 있다.
      const dailySends = await trx
        .select({ id: userServiceSchema.phoneVerifications.id })
        .from(userServiceSchema.phoneVerifications)
        .where(
          and(
            eq(userServiceSchema.phoneVerifications.phoneNumber, phoneNumber),
            gt(userServiceSchema.phoneVerifications.createdAt, new Date(Date.now() - DAILY_WINDOW_MS)),
          ),
        )
        .limit(DAILY_LIMIT);

      if (dailySends.length >= DAILY_LIMIT) {
        throw new PhoneVerificationException({
          message: '오늘 받을 수 있는 인증번호를 모두 사용했습니다. 내일 다시 시도해 주세요.',
          errorCode: 'DAILY_LIMIT_EXCEEDED',
          httpStatus: HttpStatus.TOO_MANY_REQUESTS,
        });
      }

      // 1. 번호 형식 검증. 존재하지 않는 번호는 발송 API 가 걸러낸다.
      if (!isKoreanMobileNumber(phoneNumber)) {
        throw new PhoneVerificationException({
          message: '올바른 휴대폰 번호가 아닙니다',
          errorCode: 'INVALID_PHONE_NUMBER',
          httpStatus: HttpStatus.BAD_REQUEST,
        });
      }

      // 2. 기존 미검증 코드 만료 처리
      await this.expireExistingCodesService.expireExistingCodes(this.servedTenantId, phoneNumber, trx);

      // 3. 인증 코드 생성
      const code = this.generateCode();

      // 4. DB에 저장
      await trx.insert(userServiceSchema.phoneVerifications).values({
        phoneNumber,
        code: code.toString(),
        purpose: _purpose,
        channel: _channel,
        expiresAt: new Date(Date.now() + 3 * 60 * 1000), // 3분
        tenantId: this.servedTenantId,
      });

      // 5. 발송 (notification 서비스에 위임)
      // Note: 외부 API 호출이 트랜잭션 내부에 있음
      // 발송 실패 시 DB도 함께 롤백됨
      await this.smsSender.send(phoneNumber, `[아몬드영] 인증번호: ${code}`, _channel);

      return _channel === 'KAKAO' ? '카카오톡으로 인증번호를 보냈습니다' : '인증번호가 발송되었습니다';
    }, tx);
  }

  private generateCode() {
    return randomInt(100000, 1000000);
  }
}
