import { Body, Controller, Header, HttpCode, Post, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import {
  CreateCsIntakeDto,
  CsIntakeCommandDto,
  CsIntakeOutcomeQueryDto,
  CsIntakeRecentQueryDto,
} from '../dto/cs-intake.dto';
import { CsIntakesService } from '../services/cs-intakes.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] } | undefined;

@ApiTags('CS Intakes')
@ApiBearerAuth()
@Controller('cs-intakes')
export class CsIntakesController {
  constructor(private readonly service: CsIntakesService) {}

  @RequirePermission('cs.inquiry.write')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post()
  @ApiOperation({ summary: '주문 CS 접수' })
  create(@Body() input: CreateCsIntakeDto, @User() user: AuthenticatedUser) {
    return this.service.create(input, this.actor(user));
  }

  @RequirePermission('cs.inquiry.write')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post('resume')
  @ApiOperation({ summary: '미해결 CS 접수 재개' })
  resume(@Body() input: CsIntakeCommandDto, @User() user: AuthenticatedUser) {
    return this.service.resume(input.intakeId, input, this.actor(user));
  }

  @RequirePermission('cs.inquiry.write')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post('recent')
  @ApiOperation({ summary: '내 주문 CS 접수 확인' })
  recent(@Body() input: CsIntakeRecentQueryDto, @User() user: AuthenticatedUser) {
    return this.service.recent(input.salesOrderId, this.actor(user));
  }

  @RequirePermission('cs.inquiry.write')
  @Header('Cache-Control', 'no-store')
  @HttpCode(200)
  @Post('outcome')
  @ApiOperation({ summary: 'CS 접수 결과 확인' })
  outcome(@Body() input: CsIntakeOutcomeQueryDto, @User() user: AuthenticatedUser) {
    return this.service.read(input.intakeId, this.actor(user));
  }

  private actor(user: AuthenticatedUser): { id: string; roles: readonly string[] } {
    const id = user?.id ?? user?.userId ?? user?.sub;
    if (!id) throw new UnauthorizedException();
    return { id, roles: user?.roles ?? [] };
  }
}
