import {
  Controller,
  ForbiddenException,
  Get,
  Header,
  Param,
  ParseUUIDPipe,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { PermissionCheckpoints, RequirePermission, User } from '@app/authorization';
import { StockHoldReasonDto } from '../dto/stock-hold-reason.dto';
import { StockHoldReasonReader } from '../stock-hold/stock-hold-reason.reader';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] };

@ApiTags('Outbound')
@Controller('shipments')
export class StockHoldReasonController {
  constructor(
    private readonly reader: StockHoldReasonReader,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @RequirePermission('fulfillment.hold_reason.read')
  @Get(':id/stock-hold/reasons/:fulfillmentOrderId')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '선택한 출고주문의 현재 배정 제외·발송 보류 사유를 읽는다' })
  @ApiOkResponse({ type: StockHoldReasonDto })
  reasons(
    @Param('id', ParseUUIDPipe) shipmentId: string,
    @Param('fulfillmentOrderId', ParseUUIDPipe) fulfillmentOrderId: string,
    @User() user: AuthenticatedUser | undefined,
  ): Promise<StockHoldReasonDto> {
    // AuthenticationService validates sub; prefer it over extra JWT claims when recording access.
    const actorId = user?.sub ?? user?.userId ?? user?.id;
    if (!actorId) throw new UnauthorizedException('Authenticated actor is required');
    if (
      !this.checkpoints.check('fulfillment.hold_reason_read', { roles: user?.roles ?? [] }, ['fulfillment.order.read'])
    ) {
      throw new ForbiddenException('Fulfillment order read permission required');
    }

    return this.reader.load(shipmentId, fulfillmentOrderId, actorId);
  }
}
