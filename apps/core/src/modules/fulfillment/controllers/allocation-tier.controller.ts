import { Body, Controller, Headers, HttpCode, HttpStatus, Post, UnauthorizedException } from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import {
  AllocationTierPreviewDto,
  AllocationTierResultDto,
  AllocationTierTargetDto,
  ChangeAllocationTierDto,
} from '../dto/allocation-tier.dto';
import { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { AllocationTierService } from '../allocation-tier/allocation-tier.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] };

/** 주문의 재고 배정 순위 — 미리 보고 바꾼다 (설계 §7). 옛 우선할당(`/shipments/:id/stock-priority`)을 대신한다. */
@ApiTags('Outbound')
@Controller('allocation-tiers')
export class AllocationTierController {
  constructor(private readonly allocationTiers: AllocationTierService) {}

  @RequirePermission('fulfillment.shipment.read')
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '순위 변경 미리보기 — 재고를 얻는 줄·잃는 줄, 나갈 수 있음이 바뀌는 상자. 저장하지 않는다' })
  @ApiOkResponse({ type: AllocationTierPreviewDto })
  preview(@Body() dto: AllocationTierTargetDto): Promise<AllocationTierPreviewDto> {
    return this.allocationTiers.preview(dto);
  }

  @RequirePermission('fulfillment.reservation.transfer')
  @Post()
  @ApiOperation({ summary: '순위를 바꾼다 — 미리보기의 token 과 사유를 받는다' })
  @ApiOkResponse({ type: AllocationTierResultDto })
  @ApiConflictResponse({
    description:
      '`ALLOCATION_TIER_PREVIEW_STALE` 미리 본 뒤 바뀜(다시 미리 본다) · `ALLOCATION_TIER_BLOCKED` 셀메이트에 넘긴 주문·입점사 상자 · `STOCK_ALLOCATION_BUSY` 잠시 뒤 다시',
  })
  change(
    @Body() dto: ChangeAllocationTierDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<AllocationTierResultDto> {
    return this.allocationTiers.change(dto, idempotencyKey ?? '', this.actor(user));
  }

  private actor(user: AuthenticatedUser | undefined): ShipmentPlanningActor {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return { id, roles: Array.isArray(user?.roles) ? user.roles : [] };
  }
}
