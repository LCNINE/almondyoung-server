import { Body, Controller, ForbiddenException, Post, UnauthorizedException } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PermissionCheckpoints, PiiWrite, RequirePermission, User } from '@app/authorization';
import { CreateCsIntakeDto } from '../dto/create-cs-intake.dto';
import { CsIntakesService } from '../services/cs-intakes.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: readonly string[] } | undefined;

@ApiTags('CS Intakes')
@ApiBearerAuth()
@Controller('cs-intakes')
export class CsIntakesController {
  constructor(
    private readonly service: CsIntakesService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @PiiWrite({ fields: ['subject', 'description', 'externalThreadRef'] })
  @RequirePermission('cs.inquiry.write')
  @Post()
  @ApiOperation({ summary: '주문 상담 접수' })
  create(@Body() dto: CreateCsIntakeDto, @User() user: AuthenticatedUser) {
    if (!this.checkpoints.check('cs_intake.order_read', { roles: user?.roles ?? [] }, ['order.order.read'])) {
      throw new ForbiddenException({
        message: 'Order read permission is required',
        requiredPermissions: ['order.order.read'],
      });
    }

    const actorId = user?.id ?? user?.userId ?? user?.sub;
    if (!actorId) throw new UnauthorizedException();

    return this.service.create(dto, actorId);
  }
}
