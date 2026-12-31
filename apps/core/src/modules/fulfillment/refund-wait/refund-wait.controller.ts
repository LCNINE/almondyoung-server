import { Body, Controller, Get, HttpCode, Param, Post, UnauthorizedException } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { RefundWaitResponseDto, StartRefundWaitDto } from './refund-wait.dto';
import { RefundWaitManager } from './refund-wait.manager';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string };

@ApiTags('SalesOrders')
@Controller('refund-waits')
export class RefundWaitController {
  constructor(private readonly manager: RefundWaitManager) {}

  @RequirePermission('order.order.cancel')
  @Post()
  @HttpCode(200)
  @ApiOperation({ summary: '전액 환불을 보내기 전에 출고를 멈추고, 환불이 끝나면 주문을 취소하도록 남긴다' })
  @ApiOkResponse({ type: RefundWaitResponseDto })
  async start(@Body() dto: StartRefundWaitDto, @User() user: AuthenticatedUser): Promise<RefundWaitResponseDto> {
    return { wait: await this.manager.start(dto.intentId, this.actorId(user)) };
  }

  @RequirePermission('payment.payment.read')
  @Get('by-intent/:intentId')
  @ApiOkResponse({ type: RefundWaitResponseDto })
  async view(@Param('intentId') intentId: string): Promise<RefundWaitResponseDto> {
    return { wait: await this.manager.view(intentId) };
  }

  @RequirePermission('order.order.cancel')
  @Post('by-intent/:intentId/check')
  @HttpCode(200)
  @ApiOperation({ summary: '환불이 끝났는지 지금 확인한다' })
  @ApiOkResponse({ type: RefundWaitResponseDto })
  async check(@Param('intentId') intentId: string): Promise<RefundWaitResponseDto> {
    return { wait: await this.manager.check(intentId) };
  }

  @RequirePermission('order.order.cancel')
  @Post('by-intent/:intentId/release')
  @HttpCode(200)
  @ApiOperation({ summary: '환불하지 않기로 하고 출고 보류를 푼다. 환불이 처리 중이거나 끝났으면 409' })
  @ApiOkResponse({ type: RefundWaitResponseDto })
  async release(@Param('intentId') intentId: string, @User() user: AuthenticatedUser): Promise<RefundWaitResponseDto> {
    return { wait: await this.manager.release(intentId, this.actorId(user)) };
  }

  private actorId(user: AuthenticatedUser | undefined): string {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return id;
  }
}
