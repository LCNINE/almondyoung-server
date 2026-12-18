import { Body, Controller, Headers, Param, ParseUUIDPipe, Post, UnauthorizedException } from '@nestjs/common';
import { ApiHeader, ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { IsString, Matches, MaxLength } from 'class-validator';
import { ApiProperty } from '@nestjs/swagger';
import { SupplierDeliveryConfirmationManager } from '../supplier-shipment/supplier-delivery-confirmation.manager';

class ConfirmSupplierDeliveryDto {
  @ApiProperty({ description: '배송 확인 근거', maxLength: 1000 })
  @IsString()
  @Matches(/\S/)
  @MaxLength(1000)
  evidence: string;
}

type AuthenticatedUser = { id?: string; userId?: string; sub?: string };

@ApiTags('Supplier delivery')
@Controller('supplier-shipments')
export class SupplierDeliveryConfirmationController {
  constructor(private readonly confirmations: SupplierDeliveryConfirmationManager) {}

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
    return this.confirmations.confirm(shipmentId, dto.evidence, idempotencyKey ?? '', actorId);
  }
}
