import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  Param,
  ParseUUIDPipe,
  Post,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { ConfirmSupplierDeliveryDto } from '../dto/confirm-supplier-delivery.dto';
import { SupplierDeliveryConfirmationService } from '../supplier-shipment/supplier-delivery-confirmation.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string };

@ApiTags('Supplier delivery')
@Controller('supplier-shipments')
export class SupplierDeliveryConfirmationController {
  constructor(private readonly confirmations: SupplierDeliveryConfirmationService) {}

  @RequirePermission('fulfillment.supplier.delivery_confirm')
  @Post(':shipmentId/delivery-confirmations')
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOperation({ summary: '공급처 상자의 배송완료를 근거와 함께 확인한다' })
  confirm(
    @Param('shipmentId', ParseUUIDPipe) shipmentId: string,
    @Body() dto: ConfirmSupplierDeliveryDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ) {
    const actorId = user?.userId ?? user?.id ?? user?.sub;
    if (!actorId) throw new UnauthorizedException('인증된 담당자가 필요합니다.');
    if (!idempotencyKey?.trim()) throw new BadRequestException('Idempotency-Key 가 필요합니다');

    return this.confirmations.confirm(shipmentId, dto.evidence, idempotencyKey, actorId);
  }
}
