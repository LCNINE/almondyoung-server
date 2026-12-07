import { DbService } from '@app/db';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { Test } from '@nestjs/testing';
import * as bcrypt from 'bcrypt';
import { FastifyReply } from 'fastify';
import { Cafe24LinkService } from '../cafe24-link/cafe24-link.service';
import { ConsentsService } from '../consents/consents.service';
import { PlatformOperatorManager } from '../iam/tenancy/platform-operator.manager';
import { RoleAssignmentManager } from '../iam/assignments/role-assignment.manager';
import { TokensService } from '../tokens/tokens.service';
import { UsersService } from '../users/users.service';
import { SERVED_TENANT_ID } from '../../tenancy/served-tenant';
import { AuthService } from './auth.service';
import { LoginAttemptLimiter } from './login-attempt.limiter';

describe('AuthService 로그인 시도 한도', () => {
  const USER = { id: 'user-1', loginId: 'member', password: bcrypt.hashSync('right-password', 4) };
  const reply = {} as FastifyReply;
  let service: AuthService;
  let limiter: { begin: jest.Mock; failed: jest.Mock; clear: jest.Mock };
  let issued: jest.SpyInstance;

  beforeEach(async () => {
    limiter = { begin: jest.fn().mockResolvedValue(true), failed: jest.fn(), clear: jest.fn() };

    const module = await Test.createTestingModule({
      providers: [
        AuthService,
        {
          provide: UsersService,
          useValue: {
            findUserByLoginIdInTenant: jest.fn(async (_t: string, id: string) => (id === USER.loginId ? USER : null)),
          },
        },
        { provide: JwtService, useValue: {} },
        { provide: ConfigService, useValue: { get: jest.fn(), getOrThrow: jest.fn() } },
        { provide: DbService, useValue: { db: {} } },
        { provide: 'STREAM_PUBLISHER_users.events.v1', useValue: { publishEvent: jest.fn() } },
        { provide: ConsentsService, useValue: {} },
        { provide: TokensService, useValue: {} },
        { provide: Cafe24LinkService, useValue: {} },
        { provide: RoleAssignmentManager, useValue: {} },
        { provide: PlatformOperatorManager, useValue: {} },
        { provide: SERVED_TENANT_ID, useValue: '1' },
        { provide: LoginAttemptLimiter, useValue: limiter },
      ],
    }).compile();

    service = module.get(AuthService);
    // 토큰 발급은 이 스펙의 관심 밖이다 — 거기까지 갔는지만 본다.
    issued = jest.spyOn(service as never, 'setRefreshToken').mockResolvedValue({ refreshToken: 'r' } as never);
    jest.spyOn(service as never, 'setAccessToken').mockResolvedValue({ accessToken: 'a' } as never);
    jest.spyOn(service as never, 'lastActivityAtUpdate').mockResolvedValue(undefined as never);
  });

  it('맞히면 횟수를 지우고 로그인한다', async () => {
    await expect(service.signIn({ loginId: 'member', password: 'right-password' } as never, reply)).resolves.toEqual({
      accessToken: 'a',
      refreshToken: 'r',
    });
    expect(limiter.clear).toHaveBeenCalledWith(USER.id);
    expect(limiter.failed).not.toHaveBeenCalled();
  });

  it('틀리면 틀린 것으로 세고 같은 문구로 거절한다', async () => {
    await expect(service.signIn({ loginId: 'member', password: 'wrong' } as never, reply)).rejects.toMatchObject({
      status: 400,
    });
    expect(limiter.failed).toHaveBeenCalledWith(USER.id);
    expect(limiter.clear).not.toHaveBeenCalled();
    expect(issued).not.toHaveBeenCalled();
  });

  it('잠긴 동안에는 맞는 비밀번호도 429 로 거절하고 틀린 것으로 세지 않는다', async () => {
    limiter.begin.mockResolvedValue(false);

    await expect(
      service.signIn({ loginId: 'member', password: 'right-password' } as never, reply),
    ).rejects.toMatchObject({ status: 429 });
    expect(limiter.failed).not.toHaveBeenCalled();
    expect(issued).not.toHaveBeenCalled();
  });

  it('없는 아이디는 세지 않는다', async () => {
    await expect(service.signIn({ loginId: 'nobody', password: 'x' } as never, reply)).rejects.toMatchObject({
      status: 400,
    });
    expect(limiter.begin).not.toHaveBeenCalled();
  });
});
