import { JwtPayload, RequirePermission, ServiceKeyRoute, StoreRoute, PiiResponse } from '@app/authorization';
import { TenancyConfig } from '@app/tenancy';
import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Inject,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiQuery, ApiResponse, ApiTags } from '@nestjs/swagger';
import { User } from 'apps/user-service/database/drizzle/schema';
import { Public } from '../../commons/decorator/public.decorator';
import { InternalApiKeyGuard } from '../../commons/guards/internal-api-key.guard';
import { InternalContactsRequestDto } from './dto/internal-contacts.request.dto';
import { InternalContactsByPhoneRequestDto } from './dto/internal-contacts-by-phone.request.dto';
import { WithdrawMarketingConsentRequestDto } from './dto/withdraw-marketing-consent.request.dto';
import { ReplayWithdrawnRequestDto } from './dto/replay-withdrawn.request.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserRolesResponse } from './dto/user-role-scopes.response.dto';
import { UserResponseDto } from './dto/user.response.dto';
import { UserDetailsResponseDto } from './dto/user-details.response.dto';
import { UsersService } from './users.service';
import { WithdrawnReplayService } from './withdrawn-replay.service';
import { CurrentUser } from '@app/shared/decorators/current-user.decorator';
import { SERVED_TENANT_ID } from '../../tenancy/served-tenant';
import { ServedTenantData } from '../../tenancy/served-tenant.guard';
import { internalCallTenant } from '../../tenancy/internal-call-tenant';

@ApiTags('Users')
@ApiBearerAuth()
@Controller('users')
export class UsersController {
  constructor(
    private readonly usersService: UsersService,
    private readonly withdrawnReplayService: WithdrawnReplayService,
    // 가입 폼의 사전 중복 체크·이메일 고객 조회는 앱 설정 T 안에서 묻는다 — 고객 가입 계정이 T 의 것이다(ADR-0056).
    @Inject(SERVED_TENANT_ID) private readonly servedTenantId: string,
    private readonly tenancy: TenancyConfig,
  ) {}

  @ApiOperation({ summary: '이메일로 사용자 찾기' })
  @ApiResponse({
    status: 200,
    description: '사용자 조회 성공',
    type: UserResponseDto,
  })
  @ApiQuery({ name: 'email', description: '찾고자 하는 사용자의 이메일' })
  @PiiResponse({ fields: { username: 'name', email: 'email' }, subjects: [{ path: 'id', type: 'user' }] })
  // 고객 조회 — T 데이터. 같은 컨트롤러의 `/users/me` 는 계정이라 모든 테넌트가 쓴다.
  @ServedTenantData()
  @RequirePermission('customer.profile.read')
  @Get('find-by-email')
  // 이메일 하나로 loginId·실명이 나오므로 공개하면 익명 열거가 된다.
  // 유일한 호출자는 어드민 "주문 수동입력 > 고객 검색"이고, 같은 화면의 /admin/users/:id 와 동일 스코프.
  // 사전 중복확인이 필요한 가입 폼은 boolean 만 주는 email-available 을 쓴다.
  @HttpCode(HttpStatus.OK)
  async findUserByEmail(@Query('email') email: string) {
    // @ServedTenantData 가 토큰 테넌트 = T 를 이미 보장한다 — 다른 테넌트의 같은 이메일 계정은 이 화면의 고객이 아니다.
    return this.usersService.findUserByEmailInTenant(this.servedTenantId, email);
  }

  @ApiOperation({
    summary: '이메일 가입 가능 여부 확인',
    description: '회원가입 폼의 사전 중복 체크용. 사용자 정보(PII)를 노출하지 않고 가입 가능 여부만 반환한다.',
  })
  @ApiResponse({
    status: 200,
    description: 'available=true 면 가입 가능(미사용), false 면 이미 사용 중',
  })
  @ApiQuery({ name: 'email', description: '확인할 이메일' })
  @Get('email-available')
  @Public()
  @HttpCode(HttpStatus.OK)
  async checkEmailAvailable(@Query('email') email: string): Promise<{ available: boolean }> {
    const normalized = (email ?? '').trim();
    if (!normalized) {
      throw new BadRequestException('이메일을 입력해주세요.');
    }
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)) {
      throw new BadRequestException('올바른 이메일 형식이 아닙니다.');
    }
    const available = await this.usersService.isEmailAvailable(this.servedTenantId, normalized);
    return { available };
  }

  @ApiOperation({
    summary: '로그인 ID 가입 가능 여부 확인',
    description: '회원가입 폼의 사전 중복 체크용. 사용자 정보(PII)를 노출하지 않고 가입 가능 여부만 반환한다.',
  })
  @ApiResponse({
    status: 200,
    description: 'available=true 면 가입 가능(미사용), false 면 이미 사용 중',
  })
  @ApiQuery({ name: 'loginId', description: '확인할 로그인 ID' })
  @Get('login-id-available')
  @Public()
  @HttpCode(HttpStatus.OK)
  async checkLoginIdAvailable(@Query('loginId') loginId: string): Promise<{ available: boolean }> {
    const normalized = (loginId ?? '').trim();
    if (!normalized) {
      throw new BadRequestException('아이디를 입력해주세요.');
    }
    // 가입 폼과 같은 규칙. 형식이 틀린 값으로 존재 여부를 캐는 조회를 막는 역할도 겸한다.
    if (!/^[a-z0-9]{4,20}$/.test(normalized)) {
      throw new BadRequestException('아이디는 영문 소문자와 숫자만, 4~20자로 입력해주세요.');
    }
    const available = await this.usersService.isLoginIdAvailable(this.servedTenantId, normalized);
    return { available };
  }

  @ApiOperation({
    summary: '닉네임 가입 가능 여부 확인',
    description: '회원가입 폼의 사전 중복 체크용. 사용자 정보(PII)를 노출하지 않고 가입 가능 여부만 반환한다.',
  })
  @ApiResponse({
    status: 200,
    description: 'available=true 면 가입 가능(미사용), false 면 이미 사용 중',
  })
  @ApiQuery({ name: 'nickname', description: '확인할 닉네임' })
  @Get('nickname-available')
  @Public()
  @HttpCode(HttpStatus.OK)
  async checkNicknameAvailable(@Query('nickname') nickname: string): Promise<{ available: boolean }> {
    const normalized = (nickname ?? '').trim();
    if (!normalized) {
      throw new BadRequestException('닉네임을 입력해주세요.');
    }
    // 가입 폼(BaseSignUpDto)과 같은 길이 규칙.
    if (normalized.length < 2 || normalized.length > 8) {
      throw new BadRequestException('닉네임은 2~8자로 입력해주세요.');
    }
    const available = await this.usersService.isNicknameAvailable(this.servedTenantId, normalized);
    return { available };
  }

  @ApiOperation({ summary: '사용자 권한 정보 조회', deprecated: true })
  @ApiResponse({
    status: 200,
    description: '사용자 권한 정보 조회 성공',
    type: UserRolesResponse,
  })
  @StoreRoute()
  @Get('roles')
  @HttpCode(HttpStatus.OK)
  async getUserRoles(@CurrentUser() user: JwtPayload) {
    return this.usersService.getUserRoles(user.id);
  }

  @ApiOperation({ summary: '현재 사용자 정보 조회' })
  @ApiResponse({
    status: 200,
    description: '현재 사용자 정보 조회 성공',
    type: UserResponseDto,
  })
  @StoreRoute()
  @Get('me')
  @HttpCode(HttpStatus.OK)
  async getMe(@CurrentUser() user: JwtPayload): Promise<UserResponseDto> {
    return this.usersService.findActiveUserById(user.id);
  }

  @ApiOperation({ summary: '현재 사용자 프로필 상세 조회 (전화번호, 주소, 상점 정보 포함)' })
  @ApiResponse({
    status: 200,
    description: '프로필 상세 조회 성공',
    type: UserDetailsResponseDto,
  })
  @StoreRoute()
  @Get('me/profile')
  @HttpCode(HttpStatus.OK)
  async getMyProfile(@CurrentUser() user: JwtPayload): Promise<UserDetailsResponseDto> {
    return this.usersService.getUserDetails(user.id);
  }

  @ApiOperation({ summary: '내 프로필 정보 수정' })
  @ApiResponse({ status: 200, description: '프로필 수정 성공' })
  @StoreRoute()
  @Patch('me')
  @HttpCode(HttpStatus.OK)
  async updateMyProfile(@CurrentUser() user: JwtPayload, @Body() updateUserDto: UpdateUserDto) {
    await this.usersService.updateMyProfile(user.id, updateUserDto);
    return;
  }

  // ===== Internal Endpoints (서버 간 호출 전용) =====

  @ApiOperation({
    summary: '[Internal] userId 묶음으로 알림 발송용 연락처 조회',
    description:
      '크론성 알림(멤버십 갱신 사전 고지 등)이 userId 만 들고 이메일을 얻기 위한 경로. ' +
      'Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @Post('internal/contacts')
  @Public()
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async getInternalContacts(
    @Body() body: InternalContactsRequestDto,
  ): Promise<{ userId: string; email: string; username: string; phoneNumber: string | null; marketingConsent: boolean }[]> {
    return this.usersService.findContactsByIds(body.userIds);
  }

  @ApiOperation({
    summary: '[Internal] 휴대폰 번호로 활성 회원 조회',
    description: '받은 문자의 발신번호를 회원과 잇는 용도. Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  // 전화번호·발송 대상 내부 조회 넷은 호출 테넌트(x-tenant-id)의 계정만 본다. 헤더가 없으면 403(기본 테넌트 없음).
  @Post('internal/contacts/by-phone')
  @Public()
  @ServiceKeyRoute()
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async getInternalContactsByPhone(
    @Req() request: unknown,
    @Body() body: InternalContactsByPhoneRequestDto,
  ): Promise<{ userId: string; username: string }[]> {
    return this.usersService.findActiveContactsByPhone(this.callTenant(request), body.phoneNumber);
  }

  @ApiOperation({
    summary: '[Internal] 폰 문자 대량 발송 대상 (활성 회원 중 휴대폰 번호가 있는 사람)',
    description: 'Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @ApiQuery({ name: 'marketingOnly', required: false, type: Boolean })
  @Get('internal/sms-audience')
  @Public()
  @ServiceKeyRoute()
  @UseGuards(InternalApiKeyGuard)
  async getSmsAudience(@Req() request: unknown, @Query('marketingOnly') marketingOnly?: string) {
    return this.usersService.findSmsAudience(this.callTenant(request), marketingOnly === 'true');
  }

  @ApiOperation({
    summary: '[Internal] 폰 문자 대량 발송 대상 인원 요약',
    description: 'Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @Get('internal/sms-audience/summary')
  @Public()
  @ServiceKeyRoute()
  @UseGuards(InternalApiKeyGuard)
  async getSmsAudienceSummary(@Req() request: unknown) {
    return this.usersService.summarizeSmsAudience(this.callTenant(request));
  }

  @ApiOperation({
    summary: '[Internal] 정상 회원 명단 (탈퇴·휴면 제외, 호출 테넌트만)',
    description: '고객 구매 지표 화면용. Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @Get('internal/customer-roster')
  @Public()
  @ServiceKeyRoute()
  @UseGuards(InternalApiKeyGuard)
  async getCustomerRoster(@Req() request: unknown) {
    return this.usersService.findCustomerRoster(this.callTenant(request));
  }

  @ApiOperation({
    summary: '[Internal] 휴대폰 번호로 마케팅 수신 동의 철회',
    description:
      '문자 답장 "수신거부" 처리용. 호출 테넌트에서 같은 번호를 쓰는 계정 전부를 철회한다. ' +
      'Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @Post('internal/marketing-consent/withdraw')
  @Public()
  @ServiceKeyRoute()
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async withdrawMarketingConsent(
    @Req() request: unknown,
    @Body() body: WithdrawMarketingConsentRequestDto,
  ): Promise<{ userIds: string[]; withdrawnUserIds: string[] }> {
    return this.usersService.withdrawMarketingConsentByPhone(this.callTenant(request), body.phoneNumber, body.via);
  }

  @ApiOperation({
    summary: '[Internal] 이미 탈퇴한 회원의 UserDeleted 재발행 (#786 백필)',
    description:
      '치환 이메일 마커(withdrawn_…@deleted.invalid)를 가진 회원만 고른다. 호출자는 운영자(curl)다. ' +
      'dryRun: true 로 건수를 먼저 본다 — membership 도 이 이벤트를 받아 남은 구독을 해지한다. ' +
      'Authorization: Bearer ${USER_SERVICE_INTERNAL_KEY} 필요.',
  })
  @Post('internal/replay-withdrawn')
  @Public()
  @UseGuards(InternalApiKeyGuard)
  @HttpCode(HttpStatus.OK)
  async replayWithdrawn(@Body() body: ReplayWithdrawnRequestDto) {
    return this.withdrawnReplayService.replay(body);
  }

  // `GET /users/:id` 는 제거됐다. 유일한 호출자였던 storefront 가입 콜백이 사라졌고,
  // Tempo 트레이스상 7일간 호출 0건이었다. 사용자 단건 조회가 다시 필요하면
  // 본인은 /users/me, 어드민은 /admin/users/:id 를 쓴다.
  // (UsersService.findUserById 는 OIDC·인증 등 13곳에서 쓰이므로 그대로 남아있다.)

  private callTenant(request: unknown): string {
    return internalCallTenant(request, this.tenancy.tenants);
  }
}
