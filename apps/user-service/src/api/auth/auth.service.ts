import { DbService, InjectDb } from '@app/db';
import { InjectPublisher, PublisherFor } from '@app/events';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  Optional,
  Res,
  UnauthorizedException,
} from '@nestjs/common';
import { RoleAssignmentManager } from '../iam/assignments/role-assignment.manager';
import { PlatformOperatorManager } from '../iam/tenancy/platform-operator.manager';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import * as jwt from 'jsonwebtoken';
import { USER_STREAM } from '@packages/event-contracts/streams';
import {
  User,
  UserWithoutPassword,
  userServiceEnums,
  userServiceSchema,
  type UserServiceSchema,
  type UserServiceTx,
} from 'apps/user-service/database/drizzle/schema';
import * as bcrypt from 'bcrypt';
import { LOGIN_LOCK_MINUTES, LoginAttemptLimiter } from './login-attempt.limiter';
import { and, eq, gt, isNull, or } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { DbTransaction, IUser, ProviderType } from '../../commons/types';
import {
  INTERNAL_TOKEN_AUDIENCE,
  JWT_ACCESS_TOKEN_EXPIRATION,
  JWT_EMAIL_VERIFICATION_ACCESS_TOKEN_EXPIRATION,
  JWT_PIN_RESET_VERIFICATION_TOKEN_EXPIRATION,
  JWT_REFRESH_TOKEN_EXPIRATION,
  JWT_REFRESH_TOKEN_LONG_EXPIRATION,
  JWT_RESET_PASSWORD_ACCESS_TOKEN_EXPIRATION,
  JWT_SIGNUP_CALLBACK_TOKEN_EXPIRATION,
  JWT_SOCIAL_CALLBACK_TOKEN_EXPIRATION,
  SIGNUP_CALLBACK_TOKEN_PURPOSE,
  SOCIAL_CALLBACK_TOKEN_PURPOSE,
} from '../../constants/auth.constant';
import { ConsentsService } from '../consents/consents.service';
import { TokensService } from '../tokens/tokens.service';
import { UsersService } from '../users/users.service';
import { Cafe24LinkService } from '../cafe24-link/cafe24-link.service';
import { SignInDto } from './dto/sign-in.dto';
import { LocalSignUpDto } from './dto/sign-up.dto';
import { getCookieOptions, getDomain, logCookieDebugInfo } from './utils/cookies';
import { generateSocialNickname } from './utils/generate-social-nickname';
import { isSamePhoneNumber } from '../../commons/utils/phone-number';
import { SERVED_TENANT_ID } from '../../tenancy/served-tenant';
import { readPhoneProof } from '../phone-verification/phone-proof';
import { NotFoundError } from '@app/shared';
import { inAccountTenant } from '../../tenancy/account-event-tenant';
import { accountUniqueFieldOf } from '../users/account-unique-field';

const INVALID_CREDENTIALS_MESSAGE = '아이디 또는 비밀번호가 올바르지 않습니다';
const LOGIN_LOCKED_MESSAGE = `비밀번호를 여러 번 틀려 로그인을 잠시 막았어요. ${LOGIN_LOCK_MINUTES}분 뒤에 다시 시도해 주세요.`;
const NO_MATCHING_ACCOUNT_MESSAGE = '입력하신 정보와 일치하는 계정이 없습니다';
const PHONE_PROOF_REQUIRED_MESSAGE = '휴대폰 인증이 필요합니다';
/** 재설정 토큰의 용도 표지. 같은 비밀로 서명한 다른 토큰(세션·PIN 재설정 등)이 재설정 토큰으로 쓰이지 않게 한다. */
const PASSWORD_RESET_TOKEN_PURPOSE = 'password_reset';

const SIGN_UP_DUPLICATE_MESSAGE = {
  email: '이미 가입된 이메일입니다.',
  loginId: '이미 존재하는 아이디입니다.',
  nickname: '이미 존재하는 닉네임입니다.',
} as const;
/** 소셜 가입이 중복으로 실패할 때의 안내. 카카오 콜백이 이 문구를 리디렉트 주소에 실으므로 개인정보를 담지 않는다. */
const SOCIAL_SIGN_UP_DUPLICATE_MESSAGE = 'This email already exists';

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    private readonly usersService: UsersService,
    private readonly jwtService: JwtService,
    private readonly configService: ConfigService,
    @InjectDb() private readonly dbService: DbService<UserServiceSchema>,
    @InjectPublisher(USER_STREAM)
    private readonly eventPublisher: PublisherFor<typeof USER_STREAM>,
    private readonly consentsService: ConsentsService,
    private readonly tokensService: TokensService,
    @Inject(RoleAssignmentManager)
    private readonly roleAssignments: Pick<RoleAssignmentManager, 'assertNotStaff'>,
    @Inject(PlatformOperatorManager)
    private readonly operators: Pick<PlatformOperatorManager, 'assertCanLeave'>,
    // 내부 토큰(쇼핑몰·auth-web 세션)과 고객 가입이 섬기는 테넌트.
    @Inject(SERVED_TENANT_ID) private readonly servedTenantId: string,
    private readonly loginAttempts: LoginAttemptLimiter,
    @Optional() private readonly cafe24LinkService?: Cafe24LinkService,
  ) {}

  private getClient(tx?: DbTransaction) {
    return tx ?? this.dbService.db;
  }

  private get frontendUrl(): string {
    const isProd = this.configService.get('NODE_ENV') === 'production';

    return isProd
      ? this.configService.getOrThrow('FRONTEND_URL')
      : (this.configService.get<string>('FRONTEND_URL') ?? 'http://localhost:8001');
  }

  private async inTx<T>(fn: (tx: DbTransaction) => Promise<T>, tx?: DbTransaction) {
    return tx ? fn(tx) : this.dbService.db.transaction(fn);
  }

  /**
   * @deprecated body 의 userId 를 그대로 신뢰하는 `/auth/social/set-cookie` 와 짝을 이루는 레거시 redirect.
   * storefront 가 새 social_token 흐름으로 이전한 뒤 후속 PR 에서 제거한다.
   */
  private getSocialRedirectUrl(provider: ProviderType, userId: string): string {
    return new URL(`/${provider}/callback?userId=${userId}`, this.frontendUrl).toString();
  }

  /**
   * 신규 소셜 콜백 redirect. URL fragment 에 단발성 social_token 만 실어 보내,
   * storefront 는 이 토큰을 `/auth/callback/social` 에 제출해 세션을 시작한다.
   * userId 는 URL 에 노출되지 않는다.
   */
  private getSocialRedirectUrlWithToken(provider: ProviderType, socialToken: string): string {
    const url = new URL(`/${provider}/callback`, this.frontendUrl);
    url.searchParams.set('social_token', socialToken);
    return url.toString();
  }

  /**
   * 단발성 social_token 발급. signInWithSocial 직후 storefront 콜백 페이지로 한 번 왕복하기 위한 용도.
   * `signupToken` 과 동일 패턴 — secret/TTL 만 따로, purpose claim 으로 교차 사용 차단.
   */
  private async issueSocialCallbackToken(userId: string): Promise<string> {
    return this.jwtService.signAsync(
      { sub: userId, purpose: SOCIAL_CALLBACK_TOKEN_PURPOSE },
      {
        secret: this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
        expiresIn: JWT_SOCIAL_CALLBACK_TOKEN_EXPIRATION,
      },
    );
  }

  /**
   * 단발성 signup_token 발급. signUp 직후 / verify-email 직후 auth-web /callback/signup 으로
   * 한 번 왕복하기 위한 용도. 짧은 TTL + purpose claim 으로 다른 verification JWT 와 분리.
   */
  private async issueSignupCallbackToken(userId: string): Promise<string> {
    return this.jwtService.signAsync(
      { sub: userId, purpose: SIGNUP_CALLBACK_TOKEN_PURPOSE },
      {
        secret: this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
        expiresIn: JWT_SIGNUP_CALLBACK_TOKEN_EXPIRATION,
      },
    );
  }

  async signUp(
    signUpDto: LocalSignUpDto,
    @Res() reply: FastifyReply,
    redirect_to?: string,
  ): Promise<{ userId: string; signupToken: string; message: string }> {
    const {
      email,
      username,
      nickname,
      password,
      loginId,
      isOver14,
      termsOfService,
      electronicTransaction,
      privacyPolicy,
      thirdPartySharing,
      marketingConsent,
      birthday,
      phoneNumber,
      encryptedIdToken,
    } = signUpDto;

    const redirectTo = redirect_to ?? '/';

    try {
      return await this.dbService.db.transaction(async (tx) => {
        const client = this.getClient(tx);

        // 이메일, 아이디, 닉네임 각각 중복 체크 — 새 계정의 테넌트(T) 안에서만 중복이다(ADR-0056).
        const [existingEmail, existingLoginId, existingNickname] = await Promise.all([
          this.usersService.findUserByEmailInTenant(this.servedTenantId, signUpDto.email, client),
          this.usersService.findUserByLoginIdInTenant(this.servedTenantId, signUpDto.loginId, client),
          this.usersService.findUserByNicknameInTenant(this.servedTenantId, signUpDto.nickname, client),
        ]);

        if (existingEmail) {
          throw new ConflictException(SIGN_UP_DUPLICATE_MESSAGE.email);
        }
        if (existingLoginId) {
          throw new ConflictException(SIGN_UP_DUPLICATE_MESSAGE.loginId);
        }
        if (existingNickname) {
          throw new ConflictException(SIGN_UP_DUPLICATE_MESSAGE.nickname);
        }

        const saltOrRounds = 10;
        const hash = await bcrypt.hash(signUpDto.password, saltOrRounds);

        // 새 사용자 생성
        const [user] = await client
          .insert(userServiceSchema.users)
          .values({
            email,
            username,
            nickname,
            loginId,
            password: hash,
            isEmailVerified: true,
            // 고객 가입 계정은 이 앱이 섬기는 테넌트의 것이다(ADR-0056).
            tenantId: this.servedTenantId,
          })
          .returning();

        // 유저 프로필에 생년월일 업데이트
        await this.usersService.updateMyProfile(
          user.id,
          {
            birthDate: birthday,
            phoneNumber,
          },
          client,
        );

        // 유저 동의 항목 생성
        await client.insert(userServiceSchema.userConsents).values({
          userId: user.id,
          isOver14,
          termsOfService,
          electronicTransaction,
          privacyPolicy,
          thirdPartySharing,
          marketingConsent,
        });

        if (encryptedIdToken && this.cafe24LinkService) {
          await this.cafe24LinkService.linkCafe24Account(user.id, encryptedIdToken, tx);
        }

        // 단발성 signup_token 발급. 호출자(auth-web)가 즉시 callbackSignup 으로 교환해 세션을 시작한다.
        // 이메일 인증은 isEmailVerified 플래그를 토글하는 별개 흐름이며 가입 시 강제하지 않는다.
        const signupToken = await this.issueSignupCallbackToken(user.id);

        return { userId: user.id, signupToken, message: '회원가입 성공' };
      });
    } catch (error) {
      if (error instanceof ConflictException || error instanceof BadRequestException) {
        throw error;
      }
      const duplicate = accountUniqueFieldOf(error);
      if (duplicate) throw new ConflictException(SIGN_UP_DUPLICATE_MESSAGE[duplicate]);
      console.error('회원가입 중 오류:', error);
      throw new InternalServerErrorException('회원가입 중 오류가 발생했습니다.');
    }
  }

  async bootstrapCafe24Signup(encryptedIdToken: string) {
    if (!this.cafe24LinkService) {
      throw new BadRequestException('Cafe24 연동이 비활성화되어 있습니다.');
    }
    return this.cafe24LinkService.issueSignupBootstrapData(encryptedIdToken);
  }

  // 회원가입 이메일 인증 완료 처리
  async signupVerifyEmail(
    token: string,
    reply: FastifyReply,
    redirectTo?: string,
  ): Promise<void | { accessToken: string }> {
    try {
      //  토큰 검증
      const verificationToken = await this.dbService.db
        .select({
          token: userServiceSchema.tokens,
          user: userServiceSchema.users,
        })
        .from(userServiceSchema.tokens)
        .innerJoin(userServiceSchema.users, eq(userServiceSchema.tokens.userId, userServiceSchema.users.id))
        .where(
          and(
            eq(userServiceSchema.tokens.value, token),
            gt(userServiceSchema.tokens.expiresAt, new Date()),
            eq(userServiceSchema.users.isEmailVerified, false),
            eq(userServiceSchema.tokens.isRevoked, false),
            eq(userServiceSchema.tokens.type, userServiceEnums.tokenTypeEnum.enumValues[2]),
          ),
        )
        .limit(1)
        .then((rows) => rows[0]);

      if (!verificationToken) {
        console.log('유효하지 않은 인증 토큰입니다.');
        throw new UnauthorizedException('유효하지 않은 인증 토큰입니다.');
      }

      //  사용자 인증 완료 처리
      await this.dbService.db
        .update(userServiceSchema.users)
        .set({
          isEmailVerified: true,
        })
        .where(eq(userServiceSchema.users.id, verificationToken.user.id));

      //  사용된 인증 토큰 삭제
      await this.tokensService.deleteTokenByValue(token);

      // 가입은 테넌트 1 쇼핑몰의 일이라 돌아갈 곳은 SIGNUP_CALLBACK_URL 하나뿐이다. (옛 REDIRECT_URL_WHITELIST 는 이 값을
      // 자기 자신과 비교해 아무것도 거르지 않았다 — 리디렉트 허용 목록은 OAuth 클라이언트 등록 주소와 테넌트 도메인이다.)
      const url = new URL(this.configService.getOrThrow('SIGNUP_CALLBACK_URL'));

      // 이메일 인증은 isEmailVerified 플래그만 토글한다. 세션은 가입 시점에 이미 발급됐거나 별도 로그인을
      // 통해 얻으므로 여기서 signup_token 을 다시 내려줄 필요가 없다.
      if (redirectTo) {
        url.searchParams.set('redirect_to', redirectTo);
      }

      await this.eventPublisher.publishEvent({
        eventType: 'UserEmailVerified',
        aggregateId: verificationToken.user.id,
        payload: {
          userId: verificationToken.user.id,
          email: verificationToken.user.email,
          name: verificationToken.user.username,
        },
      });

      return reply.status(302).redirect(url.toString());
    } catch (error) {
      if (error instanceof UnauthorizedException || error instanceof InternalServerErrorException) {
        throw error;
      }
      console.error('이메일 인증 중 오류:', error);
      throw new InternalServerErrorException('이메일 인증 중 오류가 발생했습니다.');
    }
  }

  async callbackSignup(signupToken: string, reply: FastifyReply, redirectTo?: string, tx?: DbTransaction) {
    // signup_token 검증: signupVerifyEmail 에서 발급된 단발성 JWT.
    // 이 검증을 통과해야만 userId 를 신뢰할 수 있다. (이전 구현은 body 의 userId 를 무검증으로 신뢰 → 계정 탈취 가능)
    let userId: string;
    try {
      const payload = await this.jwtService.verifyAsync<{ sub?: string; purpose?: string }>(signupToken, {
        secret: this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
      });
      if (payload.purpose !== SIGNUP_CALLBACK_TOKEN_PURPOSE || !payload.sub) {
        throw new UnauthorizedException('유효하지 않은 signup token 입니다');
      }
      userId = payload.sub;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('유효하지 않은 signup token 입니다');
    }

    return this.inTx(async (trx) => {
      const user = await this.usersService.findUserById(userId, trx);
      if (!user) throw new NotFoundException('존재하지 않는 사용자입니다');

      // 기본 역할 설정을 'user'로 하고 기본권한 부여
      await this.usersService.assignDefaultRoleToUser(user.id, this.servedTenantId, trx);

      const { accessToken } = await this.setAccessToken(user, reply, trx);
      const { refreshToken } = await this.setRefreshToken(user.id, reply, false, trx);
      // 마지막 활동일 업데이트
      await this.lastActivityAtUpdate(user as User, trx);

      await this.eventPublisher.publishEvent({
        eventType: 'UserCreated',
        aggregateId: user.id,
        payload: {
          userId: user.id,
          email: user.email,
          name: user.username,
        },
      });

      return { accessToken, refreshToken };
    }, tx);
  }

  // 이메일 재전송
  async resendVerificationEmail(email: string, redirectTo?: string) {
    // 이메일은 테넌트 안에서만 unique 다 — 이 재전송은 쇼핑몰(T)의 가입 흐름이다.
    const user = await this.usersService.findUserByEmailInTenant(this.servedTenantId, email);
    if (!user) throw new NotFoundException('존재하지 않는 이메일입니다');

    const expiresIn = JWT_EMAIL_VERIFICATION_ACCESS_TOKEN_EXPIRATION;

    // 새로운 인증 토큰 생성
    const verificationToken = await this.jwtService.signAsync(
      { sub: user.id },
      {
        secret: this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
        expiresIn,
      },
    );

    // 새 토큰 저장
    await this.tokensService.saveVerificationToken(
      user.id,
      verificationToken,
      new Date(Date.now() + this.parseExpiresIn(expiresIn)),
    );

    // 이메일 재발송
    await this.eventPublisher.publishEvent({
      eventType: 'UserVerification',
      aggregateId: user.id,
      payload: {
        userId: user.id,
        email: user.email,
        name: user.username,
        verificationToken: verificationToken,
        callbackUrl: this.configService.get('USER_SERVICE_URL') + `/auth/verify-email`,
        redirectTo: redirectTo ?? '/',
      },
    });

    return;
  }

  /**
   * @param siteTenantId 로그인 화면의 테넌트(auth-web 이 보증 헤더로 싣는다). 안 오면 쇼핑몰이 직접 부르는 로그인이라 앱 설정 T 다.
   *   어느 쪽이든 그 테넌트의 계정만 찾는다 — 다른 테넌트의 계정은 «없는 아이디»와 같다(ADR-0056). 전체에서 찾는 길은 없다:
   *   아이디는 테넌트 안에서만 unique 라 전체에서 찾으면 남의 테넌트 계정이 나올 수 있다.
   */
  async signIn(
    signInDto: SignInDto,
    reply: FastifyReply,
    siteTenantId?: string,
  ): Promise<void | { accessToken: string; refreshToken: string }> {
    const user = await this.usersService.findUserByLoginIdInTenant(
      siteTenantId ?? this.servedTenantId,
      signInDto.loginId,
    );

    // 아이디 없음과 비밀번호 틀림을 구분해 알려주면 계정 존재 여부가 새고, 사용자는
    // "존재하지 않는 사용자" 를 "내 정보가 사라졌다" 로 읽는다. 두 경우를 한 문구로 묶는다(다른 테넌트의 계정도 같다).
    if (!user) throw new BadRequestException(INVALID_CREDENTIALS_MESSAGE);

    if (user.deletedAt) {
      throw new ForbiddenException('탈퇴한 계정입니다. 다시 이용하시려면 새로 가입해주세요.');
    }

    if (user.dormantAt) {
      throw new ForbiddenException('휴면 처리된 사용자입니다. 관리자에게 문의해주세요.');
    }

    // 비교보다 먼저 시도 한 번을 쓴다 — 잠긴 동안에는 맞는 비밀번호도 비교하지 않는다.
    if (!(await this.loginAttempts.begin(user.id))) {
      throw new HttpException(LOGIN_LOCKED_MESSAGE, HttpStatus.TOO_MANY_REQUESTS);
    }

    const isAuth = await bcrypt.compare(signInDto.password, user.password ?? '');
    if (!isAuth) {
      await this.loginAttempts.failed(user.id);
      throw new BadRequestException(INVALID_CREDENTIALS_MESSAGE);
    }
    await this.loginAttempts.clear(user.id);

    const { refreshToken } = await this.setRefreshToken(user.id, reply, signInDto.rememberMe);
    const { accessToken } = await this.setAccessToken(user, reply);

    // 마지막 활동일 업데이트
    await this.lastActivityAtUpdate(user);

    return { accessToken, refreshToken };
  }

  async signInWithSocial(
    socialUser: {
      name: string;
      email: string;
      providerId: string;
      redirectTo?: string;
    },
    provider: ProviderType,
    reply: FastifyReply,
    tx?: DbTransaction,
  ): Promise<void | { redirectUrl: string }> {
    const processSignIn = async (transaction: DbTransaction) => {
      const existingUser = await this._signInWithSocialWithTransaction(socialUser, provider, reply, transaction);

      if (!existingUser) {
        const newUser = await this._signUpWithSocialWithTransaction(socialUser, provider, reply, transaction);

        await this.eventPublisher.publishEvent({
          eventType: 'UserCreated',
          aggregateId: newUser.user.id,
          payload: {
            userId: newUser.user.id,
            email: newUser.user.email,
            name: newUser.user.username,
          },
        });

        return newUser;
      }

      return existingUser;
    };

    // 신규 흐름: 단발성 social_token 을 발급해 storefront 콜백 페이지로 redirect.
    // storefront 는 토큰을 /auth/callback/social 에 제출해 세션을 시작한다 (callbackSignup 과 동일 패턴).
    // 레거시 `?userId=` redirect (`getSocialRedirectUrl`) 와 `/auth/social/set-cookie` 는
    // storefront 가 새 흐름으로 이전한 뒤 후속 PR 에서 제거한다.
    if (tx) {
      const result = await processSignIn(tx);
      const socialToken = await this.issueSocialCallbackToken(result.user.id);
      return reply.status(302).redirect(this.getSocialRedirectUrlWithToken(provider, socialToken));
    } else {
      return await this.dbService.db.transaction(async (transaction) => {
        const result = await processSignIn(transaction);
        const socialToken = await this.issueSocialCallbackToken(result.user.id);
        return reply.status(302).redirect(this.getSocialRedirectUrlWithToken(provider, socialToken));
      });
    }
  }

  /**
   * storefront `/{provider}/callback` 에서 호출. 단발성 social_token 을 검증한 뒤 세션을 시작한다.
   * `callbackSignup` 과 동일한 패턴. 토큰의 purpose 가 `social_callback` 이 아니면 거부.
   */
  async callbackSocial(socialToken: string, reply: FastifyReply, tx?: DbTransaction) {
    let userId: string;
    try {
      const payload = await this.jwtService.verifyAsync<{ sub?: string; purpose?: string }>(socialToken, {
        secret: this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
      });
      if (payload.purpose !== SOCIAL_CALLBACK_TOKEN_PURPOSE || !payload.sub) {
        throw new UnauthorizedException('유효하지 않은 social token 입니다');
      }
      userId = payload.sub;
    } catch (err) {
      if (err instanceof UnauthorizedException) throw err;
      throw new UnauthorizedException('유효하지 않은 social token 입니다');
    }

    return this.inTx(async (trx) => {
      const user = await this.usersService.findUserById(userId, trx);
      if (!user) throw new NotFoundException('존재하지 않는 사용자입니다');

      const { accessToken } = await this.setAccessToken(user, reply, trx);
      const { refreshToken } = await this.setRefreshToken(user.id, reply, false, trx);
      await this.lastActivityAtUpdate(user as User, trx);

      return { accessToken, refreshToken };
    }, tx);
  }

  // 소셜 로그인
  private async _signInWithSocialWithTransaction(
    socialUser: {
      name: string;
      email: string;
      providerId: string;
    },
    provider: ProviderType,
    reply: FastifyReply,
    tx: DbTransaction,
  ) {
    // 이 소셜 신원이 붙은 T 의 계정 — 다른 테넌트 계정에 붙은 같은 신원은 여기선 처음 보는 신원이다(ADR-0056).
    const user = await this.usersService.findSocialAccountInTenant(
      this.servedTenantId,
      provider,
      socialUser.providerId,
      tx,
    );
    return user ? { user } : null;
  }

  // 소셜 회원가입
  private async _signUpWithSocialWithTransaction(
    socialUser: {
      name: string;
      email: string;
      providerId: string;
    },
    provider: ProviderType,
    reply: FastifyReply,

    tx: DbTransaction,
  ): Promise<{ user: User }> {
    // 이메일 중복 확인 — 새 계정의 테넌트(T) 안에서만 중복이다.
    const existingUser = await this.usersService.findUserByEmailInTenant(this.servedTenantId, socialUser.email, tx);

    if (existingUser) {
      throw new Error(SOCIAL_SIGN_UP_DUPLICATE_MESSAGE);
    }

    const nickname = generateSocialNickname();

    // 새 사용자 생성 — 같은 이메일·아이디(`<provider>_<id>`)의 동시 가입이면 (테넌트, …) unique 에 걸린다. DB 오류 원문엔
    // 질의 파라미터(이메일·이름)가 들어 있어 그대로 던지면 콜백 리디렉트 주소로 나간다.
    const [newUser] = await tx
      .insert(userServiceSchema.users)
      .values({
        loginId: `${provider}_${socialUser.providerId}`,
        username: socialUser.name,
        nickname,
        email: socialUser.email,
        password: null,
        isEmailVerified: true,
        tenantId: this.servedTenantId,
      })
      .returning()
      .catch((error: unknown) => {
        if (accountUniqueFieldOf(error)) throw new Error(SOCIAL_SIGN_UP_DUPLICATE_MESSAGE);
        throw error;
      });

    // identity 생성
    await tx.insert(userServiceSchema.userIdentities).values({
      userId: newUser.id,
      provider: 'kakao',
      providerId: socialUser.providerId,
      providerData: {
        name: socialUser.name,
        email: socialUser.email,
      },
      tenantId: newUser.tenantId,
    });

    // 기본 역할 설정
    const userRole = await tx
      .select()
      .from(userServiceSchema.roles)
      .where(eq(userServiceSchema.roles.name, 'user'))
      .limit(1)
      .then((rows) => rows[0]);
    if (!userRole) {
      throw new Error('Default user role is not set');
    }
    await tx.insert(userServiceSchema.userRoleAssignments).values({
      userId: newUser.id,
      roleId: userRole.roleId,
      tenantId: this.servedTenantId,
    });

    return { user: newUser };
  }

  async signOut(req: FastifyRequest, reply: FastifyReply, tx?: DbTransaction) {
    return this.inTx(async (trx) => {
      const accessToken = req.cookies?.accessToken;

      try {
        if (!accessToken) {
          throw new UnauthorizedException('인증 토큰이 필요합니다.');
        }
        this.logger.log(`logout 진행중...`);

        // SLO: access token 디코드 → 사용자별 내부 token + OAuth refresh token 일괄 revoke.
        // 토큰 만료/무효라도 cookie clearing은 진행 (idempotent logout).
        let userId: string | null = null;
        try {
          // access token 은 RS256 이다(`setAccessToken`) — 모듈의 JwtService(HS256 secret)로는 검증되지 않는다.
          const payload = jwt.verify(accessToken, this.configService.getOrThrow<string>('OAUTH_JWT_PUBLIC_KEY'), {
            algorithms: ['RS256'],
          });
          if (typeof payload === 'object' && typeof payload.sub === 'string') userId = payload.sub;
        } catch {
          // ignore — proceed with cookie clear
        }

        if (userId) {
          await this.endAllSessions(userId, trx);
          this.logger.log(`SLO: revoked tokens for userId=${userId}`);
        }

        const cookieDomain = this.configService.get<string>('COOKIE_DOMAIN');
        const normalizedCookieDomain = cookieDomain
          ? cookieDomain.startsWith('.')
            ? cookieDomain
            : `.${cookieDomain}`
          : `.${getDomain(this.frontendUrl)}`;

        // 쿠키 삭제
        reply.clearCookie('accessToken', {
          path: '/',
          domain: normalizedCookieDomain,
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
        });
        reply.clearCookie('refreshToken', {
          path: '/',
          domain: normalizedCookieDomain,
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
        });
        reply.clearCookie('_medusa_jwt', {
          path: '/',
          domain: normalizedCookieDomain,
          httpOnly: true,
          secure: true,
          sameSite: 'lax',
        });

        this.logger.log(`logout 완료...`);

        return { message: '로그아웃되었습니다.' };
      } catch (error) {
        if (error instanceof UnauthorizedException) {
          throw error;
        }
        throw new BadRequestException('로그아웃 처리 중 오류가 발생했습니다.');
      }
    }, tx);
  }

  /**
   * 내부 토큰의 테넌트와 역할 — 계정은 한 테넌트의 것이라(ADR-0056) 그 계정의 테넌트와 거기서 받은 부여만. 로그인한 도메인과
   * 무관하다. 테넌트 1 계정에게는 예전(T 와 T 의 부여)과 같다.
   */
  private async accountTenantAndRoles(
    userId: string,
    tx?: DbTransaction,
  ): Promise<{ tenant: string; roles: string[] }> {
    const tenant = await this.usersService.accountTenantOf(userId, tx);
    return { tenant, roles: await this.usersService.getTokenRoleNames(userId, tenant, tx) };
  }

  private async setAccessToken(user: IUser, reply: FastifyReply, tx?: DbTransaction): Promise<{ accessToken: string }> {
    const { tenant, roles } = await this.accountTenantAndRoles(user.id, tx);

    const payload = {
      sub: user.id,
      roles,
      email: user.email,
      login_id: user.loginId,
      // 작업 기록 등 다른 서비스가 누가 했는지를 사람 이름으로 남기게
      name: user.username,
      // 역할이 계정 테넌트의 부여뿐이라 이 토큰은 그 테넌트의 것이다. 클레임만 보는 core·file-service·ai 는 이게 없으면
      // reject 모드에서 쇼핑몰 고객 요청을 «테넌트 없는 토큰»으로 거절한다.
      tenant,
    };

    const expiresIn = JWT_ACCESS_TOKEN_EXPIRATION;

    // 내부 access token도 OAuth와 동일한 RS256 키로 서명. audience로 OAuth 발급 토큰과 구분.
    // NOTE: NestJS JwtService 를 쓰지 않는 이유 — auth.module 의 JwtModule 이 모듈 레벨에
    //   `secret: JWT_VERIFICATION_TOKEN_SECRET` 을 설정해 놓았는데, JwtService.getSecretKey 의
    //   precedence 가 `options?.secret || this.options.secret || (...privateKey...)` 라서
    //   호출부에서 `{ privateKey, algorithm: 'RS256' }` 을 넘겨도 모듈의 HS256 secret 이 우선
    //   적용된다. 결과적으로 jsonwebtoken 이 HMAC string 을 RS256 으로 서명하려다
    //   "must be an asymmetric key when using RS256" 으로 실패한다.
    //   → 이 경로만 jsonwebtoken 직접 호출로 우회한다.
    const accessToken = jwt.sign(payload, this.configService.getOrThrow<string>('OAUTH_JWT_PRIVATE_KEY'), {
      algorithm: 'RS256',
      expiresIn,
      issuer: this.configService.getOrThrow<string>('OAUTH_ISSUER_URL'),
      audience: INTERNAL_TOKEN_AUDIENCE,
      keyid: this.configService.getOrThrow<string>('OAUTH_JWT_KID'),
    });
    const isRailway = !!process.env.RAILWAY_ENVIRONMENT;
    const isProd = process.env.NODE_ENV === 'production';
    const corsOrigin = this.frontendUrl;
    const cookieDomain = this.configService.get('COOKIE_DOMAIN');

    // 쿠키 옵션 생성
    const cookieOptions = getCookieOptions({
      isRailway,
      isProd,
      corsOrigin,
      cookieDomain,
    });

    // 개발 환경에서만 디버깅 로그
    if (!isProd) {
      logCookieDebugInfo({ isRailway, isProd, corsOrigin }, cookieOptions);
    }

    reply.setCookie('accessToken', accessToken, cookieOptions);

    this.logger.log(`Access token issued for user: ${user.email}`);

    return { accessToken };
  }

  async setRefreshToken(
    userId: string,
    reply: FastifyReply,
    rememberMe: boolean = false,
    tx?: DbTransaction,
  ): Promise<{ refreshToken: string }> {
    const { roles } = await this.accountTenantAndRoles(userId, tx);

    // 자동 로그인 여부에 따라 만료 시간 결정
    const expiresIn = this.getRefreshTokenExpiration(rememberMe);

    const refreshToken = await this.jwtService.signAsync(
      { sub: userId, roles },
      {
        secret: this.configService.getOrThrow<string>('JWT_REFRESH_SECRET'),
        expiresIn,
      },
    );

    const expiresAt = new Date(Date.now() + this.parseExpiresIn(expiresIn));

    // 리프레시 토큰 저장 (기존 토큰 자동 삭제)
    await this.tokensService.saveRefreshToken(userId, refreshToken, roles, expiresAt, rememberMe, tx);
    const isRailway = !!process.env.RAILWAY_ENVIRONMENT;
    const isProd = process.env.NODE_ENV === 'production';
    const corsOrigin = this.frontendUrl;
    const cookieDomain = this.configService.get('COOKIE_DOMAIN');

    // 쿠키 옵션 생성
    const cookieOptions = getCookieOptions({
      isRailway,
      isProd,
      corsOrigin,
      cookieDomain,
    });

    // 개발 환경에서만 디버깅 로그
    if (!isProd) {
      logCookieDebugInfo({ isRailway, isProd, corsOrigin }, cookieOptions);
    }

    reply.setCookie('refreshToken', refreshToken, cookieOptions);

    return { refreshToken };
  }

  async restoreToken(userId: string, reply: FastifyReply, tx?: DbTransaction) {
    const client = this.getClient(tx);

    const user = await this.usersService.findUserById(userId, client);

    return await this.setAccessToken(user, reply, client);
  }

  // 찾기·재설정 셋은 앱 설정 T 의 계정만 찾는다(ADR-0056) — 찾기 화면은 쇼핑몰에만 있고, 가입이 계정을 만드는 테넌트도 T 다.
  // 같은 번호·아이디·이메일의 다른 테넌트 계정은 «없는 계정»과 같은 응답이다.
  async forgetUserId(phoneNumber: string, verificationToken: string) {
    await this.assertPhoneVerified(phoneNumber, verificationToken);

    const users = await this.usersService.findUsersByPhoneNumber(this.servedTenantId, phoneNumber);
    if (users.length === 0) throw new NotFoundException('존재하지 않는 휴대폰 번호입니다');

    return { loginIds: users.map((user) => user.loginId) };
  }

  async forgotPassword(phoneNumber: string, loginId: string, verificationToken: string) {
    const verificationId = await this.assertPhoneVerified(phoneNumber, verificationToken);

    const user = await this.usersService.findUserByLoginIdInTenant(this.servedTenantId, loginId);
    if (!user) throw new NotFoundException(NO_MATCHING_ACCOUNT_MESSAGE);

    const [profile] = await this.dbService.db
      .select({
        phoneNumber: userServiceSchema.profiles.phoneNumber,
      })
      .from(userServiceSchema.profiles)
      .where(eq(userServiceSchema.profiles.userId, user.id))
      .limit(1);

    // 저장된 표기가 E.164/하이픈/숫자로 섞여 있어 정확 비교하면 옛 계정이 항상 실패한다
    if (!profile || !isSamePhoneNumber(profile.phoneNumber ?? '', phoneNumber)) {
      throw new NotFoundException(NO_MATCHING_ACCOUNT_MESSAGE);
    }

    // 증표는 재설정 토큰 한 장으로 바꾸면 끝난다 — 같은 인증으로 두 번 발급받지 못한다.
    const [consumed] = await this.dbService.db
      .update(userServiceSchema.phoneVerifications)
      .set({ isExpired: true })
      .where(
        and(
          eq(userServiceSchema.phoneVerifications.id, verificationId),
          eq(userServiceSchema.phoneVerifications.isExpired, false),
        ),
      )
      .returning({ id: userServiceSchema.phoneVerifications.id });
    if (!consumed) throw new BadRequestException(PHONE_PROOF_REQUIRED_MESSAGE);

    const resetToken = await this.jwtService.signAsync(
      { sub: user.id, purpose: PASSWORD_RESET_TOKEN_PURPOSE },
      {
        secret: this.configService.getOrThrow('AUTH_SECRET'),
        expiresIn: JWT_RESET_PASSWORD_ACCESS_TOKEN_EXPIRATION,
      },
    );

    return { verificationToken: resetToken };
  }

  async resetPassword(token: string, password: string): Promise<void> {
    const payload = await this.jwtService.verify(token, {
      secret: this.configService.getOrThrow('AUTH_SECRET'),
    });

    if (typeof payload !== 'object' || payload === null || payload.purpose !== PASSWORD_RESET_TOKEN_PURPOSE) {
      throw new BadRequestException('비밀번호 재설정 인증이 만료되었습니다. 다시 인증해주세요');
    }

    const user: UserWithoutPassword | null = payload.sub
      ? await this.usersService.findUserByIdInTenant(this.servedTenantId, payload.sub)
      : null;

    if (!user) {
      throw new NotFoundException('존재하지 않는 사용자입니다');
    }

    const saltOrRounds = 10;
    const hash = await bcrypt.hash(password, saltOrRounds);

    // 재설정은 «계정을 되찾는» 길이다 — 옛 비밀번호로 열려 있던 세션을 남기면 되찾은 계정에 남이 그대로 남는다.
    await this.inTx(async (trx) => {
      await trx.update(userServiceSchema.users).set({ password: hash }).where(eq(userServiceSchema.users.id, user.id));
      await this.endAllSessions(user.id, trx);
      await this.loginAttempts.clear(user.id, trx);
    });

    return;
  }

  /** 이 계정의 로그인 상태를 전부 끝낸다 — 내부 refresh token 과 OAuth refresh token. 이미 나간 access token 은 만료(15분)까지 남는다. */
  private async endAllSessions(userId: string, tx: DbTransaction): Promise<void> {
    await tx
      .update(userServiceSchema.oauthTokens)
      .set({ isRevoked: true, updatedAt: new Date() })
      .where(and(eq(userServiceSchema.oauthTokens.userId, userId), eq(userServiceSchema.oauthTokens.isRevoked, false)));
    await this.tokensService.deleteAllTokens(userId, tx);
  }

  /**
   * 요청이 든 증표가 «이 번호의 인증번호를 맞힌 요청» 의 것인지 본다. 통과하면 그 인증 기록의 id.
   * 번호가 인증됐다는 사실만으로는 통과하지 못한다 — 인증 기록은 번호만 알면 누구나 가리킬 수 있다.
   */
  private async assertPhoneVerified(phoneNumber: string, verificationToken: string): Promise<number> {
    const proof = readPhoneProof(
      this.configService.getOrThrow<string>('JWT_VERIFICATION_TOKEN_SECRET'),
      verificationToken,
    );
    if (!proof || proof.phone !== phoneNumber || proof.tenant !== this.servedTenantId) {
      throw new BadRequestException(PHONE_PROOF_REQUIRED_MESSAGE);
    }

    const [verification] = await this.dbService.db
      .select({ id: userServiceSchema.phoneVerifications.id })
      .from(userServiceSchema.phoneVerifications)
      .where(
        and(
          eq(userServiceSchema.phoneVerifications.id, proof.vid),
          // 인증번호 발송이 기록하는 테넌트(앱 설정 T)와 같은 테넌트의 인증만 찾기를 연다(ADR-0056).
          eq(userServiceSchema.phoneVerifications.tenantId, this.servedTenantId),
          eq(userServiceSchema.phoneVerifications.phoneNumber, phoneNumber),
          eq(userServiceSchema.phoneVerifications.purpose, userServiceEnums.phoneVerificationPurposeEnum.enumValues[0]),
          eq(userServiceSchema.phoneVerifications.isVerified, true),
          eq(userServiceSchema.phoneVerifications.isExpired, false),
        ),
      )
      .limit(1);

    if (!verification) {
      throw new BadRequestException(PHONE_PROOF_REQUIRED_MESSAGE);
    }
    return verification.id;
  }

  async changePassword(currentPassword: string, newPassword: string, userId: string, tx?: DbTransaction) {
    const client = this.getClient(tx);

    const [user] = await client
      .select()
      .from(userServiceSchema.users)
      .where(eq(userServiceSchema.users.id, userId))
      .limit(1);

    if (!user) throw new NotFoundException('존재하지 않는 사용자입니다');

    // 소셜 로그인 사용자는 비밀번호가 없으므로 변경 불가
    if (!user.password) {
      throw new BadRequestException('소셜 로그인 사용자는 비밀번호를 변경할 수 없습니다.');
    }

    // 현재 비밀번호 검증
    const isCurrentPasswordValid = await bcrypt.compare(currentPassword, user.password);
    if (!isCurrentPasswordValid) {
      throw new BadRequestException('현재 비밀번호가 일치하지 않습니다.');
    }

    // 새 비밀번호가 현재 비밀번호와 동일한지 확인
    const isSamePassword = await bcrypt.compare(newPassword, user.password);
    if (isSamePassword) {
      throw new BadRequestException('새 비밀번호는 현재 비밀번호와 다르게 설정해주세요.');
    }

    const saltOrRounds = 10;
    const hash = await bcrypt.hash(newPassword, saltOrRounds);

    await client
      .update(userServiceSchema.users)
      .set({ password: hash, mustChangePassword: false })
      .where(eq(userServiceSchema.users.id, userId));

    // 비밀번호 변경 완료 알림 메일 (넷플릭스식 보안 알림) — 이메일이 있는 경우만
    if (user.email) {
      // 계정 페이지는 스토어프론트(마이페이지)에 있음. prod=FRONTEND_URL(스토어프론트 도메인),
      // 로컬=localhost:8000 (FRONTEND_URL 은 로컬에서 auth-web=8001 이라 사용 불가). account-linking 컨벤션 미러.
      const isProd = this.configService.get('NODE_ENV') === 'production';
      const storefrontUrl = isProd ? this.configService.getOrThrow<string>('FRONTEND_URL') : 'http://localhost:8000';
      await this.eventPublisher.publishEvent({
        eventType: 'UserPasswordChanged',
        aggregateId: userId,
        payload: {
          userId,
          email: user.email,
          name: user.username?.trim() || '고객',
          accountUrl: `${storefrontUrl}/kr/mypage/account/profile`,
        },
      });
    }
  }

  async checkPassword(password: string, userId: string, tx?: DbTransaction): Promise<void> {
    const client = await this.getClient(tx);

    const user = await client
      .select()
      .from(userServiceSchema.users)
      .where(eq(userServiceSchema.users.id, userId))
      .limit(1)
      .then((rows) => rows[0]);

    if (!user) throw new NotFoundException('존재하지 않는 사용자입니다');

    const isAuth = await bcrypt.compare(password, user.password ?? '');
    if (!isAuth) throw new UnauthorizedException('비밀번호가 일치하지 않습니다');

    return;
  }

  /**
   * 회원 탈퇴 — 식별정보를 즉시 파기(익명화)한다.
   *
   * 개인정보처리방침 제3조는 "회원 탈퇴 시 지체 없이 파기", 이용약관 제8조 ① 은 "즉시 탈퇴
   * 처리" 를 약속한다. 그래서 논리 삭제 플래그만 세우고 개인정보를 그대로 들고 있으면 안 된다.
   *
   * 남는 것은 식별정보가 제거된 껍데기 행과 동의 이력·블랙리스트뿐이다. 행 자체를 즉시 지우지
   * 않는 이유는 두 가지다 — (1) 소비자 불만·분쟁 처리 기록 3년(전자상거래법) 의 근거가 되는
   * 동의 이력이 cascade 로 함께 사라지고, (2) 블랙리스트 이력이 사라져 자격 상실자가 곧바로
   * 재가입할 수 있게 된다. 껍데기 행은 `PermanentDeleteService` 가 보관 기간 뒤에 지운다.
   *
   * 계약·결제 기록의 법정 보관(5년)은 여기가 아니라 주문 데이터가 담당한다. Medusa 의 order 는
   * customer 를 FK 로 참조하지 않고 주문자 이름·연락처·주소를 자체 스냅샷으로 들고 있어,
   * 이 익명화가 그 보관을 깨지 않는다.
   */
  async softDeleteUser(userId: string, tx?: UserServiceTx): Promise<void> {
    return this.dbService.run(async (tx) => {
      // 직원 계정은 역할이 회수되기 전에는 떠날 수 없다 — 토큰 폐기·익명화·이벤트보다 먼저 막는다.
      await this.roleAssignments.assertNotStaff(userId, tx);

      // 마지막 플랫폼 운영자는 떠날 수 없다 — 플랫폼을 관리할 사람이 없어진다. 같은 트랜잭션에서 운영자 행을 잠그고
      // 세므로 동시 탈퇴·강등이 차례로 판정된다.
      await this.operators.assertCanLeave(userId, tx);

      // 탈퇴는 세션 종료까지 포함한다. 살아있는 refresh token 을 남기면 IdP 세션이 그대로
      // 유지돼, 탈퇴한 계정이 로그인 화면을 거치지 않고 silent SSO 로 다시 들어온다.
      await tx
        .update(userServiceSchema.oauthTokens)
        .set({ isRevoked: true, updatedAt: new Date() })
        .where(
          and(eq(userServiceSchema.oauthTokens.userId, userId), eq(userServiceSchema.oauthTokens.isRevoked, false)),
        );
      await this.tokensService.deleteAllTokens(userId, tx);

      const [before] = await tx
        .select({
          email: userServiceSchema.users.email,
          username: userServiceSchema.users.username,
          tenantId: userServiceSchema.users.tenantId,
        })
        .from(userServiceSchema.users)
        .where(eq(userServiceSchema.users.id, userId))
        .limit(1);
      if (!before) throw new NotFoundError('사용자를 찾을 수 없습니다.');

      await this.anonymizeIdentity(userId, tx);

      // 탈퇴는 계정의 테넌트 일이다 — 요청 화면의 테넌트가 아니다(ADR-0056)
      await inAccountTenant(before.tenantId, () =>
        this.eventPublisher.publishEvent({
          eventType: 'UserDeleted',
          aggregateId: userId,
          payload: {
            userId,
            ...(before.email.includes('@') ? { email: before.email } : {}),
            ...(before.username ? { name: before.username } : {}),
          },
        }),
      );
    }, tx);
  }

  /**
   * 식별정보 파기. users 행의 식별 컬럼을 되돌릴 수 없는 값으로 덮고, 부가 개인정보 행은 지운다.
   *
   * loginId/email 을 비워두는 게 아니라 치환하는 이유는 두 컬럼이 NOT NULL + UNIQUE 이기 때문이다.
   * 치환은 유일성 제약을 풀어주므로, 탈퇴자가 같은 이메일·아이디로 곧바로 재가입할 수 있게 된다
   * (자발적 탈퇴자에게 재가입 제한을 두지 않는 것이 표준이고, 약관의 3년 제한은 회사가 자격을
   * 박탈한 경우에만 적용된다).
   *
   * password 를 null 로 만들어 비밀번호 대조 자체가 성립하지 않게 한다 — `signIn` 의 탈퇴 차단이
   * 어떤 이유로 우회되더라도 로그인이 되지 않는다.
   */
  private async anonymizeIdentity(userId: string, tx: UserServiceTx): Promise<void> {
    // 사용자 id 에서 파생해 충돌 없이 유일하고, 원본으로 되돌릴 수 없는 값.
    const token = userId.replace(/-/g, '');

    await tx
      .update(userServiceSchema.users)
      .set({
        loginId: `withdrawn_${token.slice(0, 20)}`, // varchar(30)
        nickname: `withdrawn_${token.slice(0, 20)}`,
        email: `withdrawn_${token}@deleted.invalid`, // varchar(60)
        username: '탈퇴회원',
        password: null,
        deletedAt: new Date(),
      })
      .where(eq(userServiceSchema.users.id, userId));

    // 서비스 이용을 위해 받았을 뿐 법정 보관 근거가 없는 정보는 이 시점에 파기한다.
    // profiles: 전화번호·주소·생년월일·프로필 이미지
    // user_identities: 소셜 로그인 연동
    // cafe24_links: 외부몰 연동 (cafe24_snapshots 의 이름·연락처가 cascade 로 함께 삭제된다)
    // wishlist / recent_views: 행태 정보
    await tx.delete(userServiceSchema.profiles).where(eq(userServiceSchema.profiles.userId, userId));
    await tx.delete(userServiceSchema.userIdentities).where(eq(userServiceSchema.userIdentities.userId, userId));
    await tx.delete(userServiceSchema.cafe24Links).where(eq(userServiceSchema.cafe24Links.userId, userId));
    await tx.delete(userServiceSchema.wishlist).where(eq(userServiceSchema.wishlist.userId, userId));
    await tx.delete(userServiceSchema.userRecentViews).where(eq(userServiceSchema.userRecentViews.userId, userId));

    // 사업자 정보(사업자번호·대표자명)와 상점 정보. 법정 보관 목록에 없어 파기 대상이고,
    // business_number 에 유일 제약이 걸려 있어 남겨두면 같은 사업자번호로 재가입한 사람이
    // 사업자 등록을 다시 하지 못한다 — 이메일·아이디를 치환하는 것과 같은 이유로 지운다.
    await tx.delete(userServiceSchema.businessLicenses).where(eq(userServiceSchema.businessLicenses.userId, userId));
    await tx.delete(userServiceSchema.shops).where(eq(userServiceSchema.shops.userId, userId));
  }

  /**
   * PIN 재설정을 위한 verification token 발급
   * 로그인 비밀번호를 검증한 후, PIN_RESET scope를 가진 JWT 토큰을 발급합니다.
   */
  async verifyPasswordAndIssuePinResetToken(
    password: string,
    userId: string,
    tx?: DbTransaction,
  ): Promise<{ verificationToken: string }> {
    // 1. 로그인 비밀번호 검증
    await this.checkPassword(password, userId, tx);

    // 2. verification token 발급 (JWT with scope: PIN_RESET)
    const payload = {
      sub: userId,
      scopes: ['PIN_RESET'],
      purpose: 'pin_reset',
    };

    const verificationToken = await this.jwtService.signAsync(payload, {
      secret: this.configService.getOrThrow<string>('AUTH_SECRET'),
      expiresIn: this.parseExpiresIn(JWT_PIN_RESET_VERIFICATION_TOKEN_EXPIRATION),
    });

    this.logger.log(`PIN reset verification token issued for user: ${userId}`);

    return { verificationToken };
  }

  // 리프레시 토큰 만료 시간 결정
  private getRefreshTokenExpiration(rememberMe: boolean) {
    if (rememberMe) {
      // 자동 로그인 체크 = 90일
      return JWT_REFRESH_TOKEN_LONG_EXPIRATION;
    } else {
      // 일반 로그인 = 2주
      return JWT_REFRESH_TOKEN_EXPIRATION;
    }
  }

  private async lastActivityAtUpdate(user: User, tx?: DbTransaction) {
    const client = this.getClient(tx);

    await client
      .update(userServiceSchema.users)
      .set({ lastActivityAt: new Date() })
      .where(eq(userServiceSchema.users.id, user.id)); // 마지막 활동일 업데이트
  }

  private parseExpiresIn(expiresIn: string): number {
    const match = expiresIn.match(/^(\d+)([smhdw])$/);
    if (!match) return 15 * 60 * 1000; // 기본값 15분

    const value = match[1];
    const unit = match[2];
    const num = parseInt(value, 10);

    switch (unit) {
      case 's':
        return num * 1000;
      case 'm':
        return num * 60 * 1000;
      case 'h':
        return num * 60 * 60 * 1000;
      case 'd':
        return num * 24 * 60 * 60 * 1000;
      case 'w':
        return num * 7 * 24 * 60 * 60 * 1000;
      default:
        return 15 * 60 * 1000;
    }
  }
}
