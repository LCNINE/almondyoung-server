import { Body, Controller, Headers, Param, ParseUUIDPipe, Post, UnauthorizedException } from '@nestjs/common';
import { ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { AllocationExclusionResultDto, ShipHoldDateDto, ShipHoldResultDto } from '../dto/stock-hold-command.dto';
import { ShipmentCommandReasonDto, ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { AllocationExclusionManager } from '../stock-hold/allocation-exclusion.manager';
import { ShipHoldManager } from '../stock-hold/ship-hold.manager';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] };

@ApiTags('Outbound')
@Controller('shipments')
export class StockHoldCommandController {
  constructor(
    private readonly exclusion: AllocationExclusionManager,
    private readonly shipHold: ShipHoldManager,
  ) {}

  @RequirePermission('fulfillment.order.hold')
  @Post(':id/allocation-exclude')
  @ApiOkResponse({ type: AllocationExclusionResultDto })
  exclude(
    @Param('id', ParseUUIDPipe) shipmentId: string,
    @Body() dto: ShipmentCommandReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<AllocationExclusionResultDto> {
    return this.exclusion.exclude(shipmentId, dto, idempotencyKey ?? '', this.actor(user));
  }

  @RequirePermission('fulfillment.order.hold')
  @Post(':id/allocation-exclude/cancel')
  @ApiOkResponse({ type: AllocationExclusionResultDto })
  cancelExclude(
    @Param('id', ParseUUIDPipe) shipmentId: string,
    @Body() dto: ShipmentCommandReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<AllocationExclusionResultDto> {
    return this.exclusion.cancel(shipmentId, dto, idempotencyKey ?? '', this.actor(user));
  }

  @RequirePermission('fulfillment.order.hold')
  @Post(':id/ship-hold')
  @ApiOkResponse({ type: ShipHoldResultDto })
  hold(
    @Param('id', ParseUUIDPipe) shipmentId: string,
    @Body() dto: ShipHoldDateDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<ShipHoldResultDto> {
    return this.shipHold.hold(shipmentId, dto, idempotencyKey ?? '', this.actor(user));
  }

  @RequirePermission('fulfillment.order.hold')
  @Post(':id/ship-hold/cancel')
  @ApiOkResponse({ type: ShipHoldResultDto })
  cancelHold(
    @Param('id', ParseUUIDPipe) shipmentId: string,
    @Body() dto: ShipmentCommandReasonDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<ShipHoldResultDto> {
    return this.shipHold.cancel(shipmentId, dto, idempotencyKey ?? '', this.actor(user));
  }

  private actor(user: AuthenticatedUser | undefined): ShipmentPlanningActor {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return { id, roles: Array.isArray(user?.roles) ? user.roles : [] };
  }
}
