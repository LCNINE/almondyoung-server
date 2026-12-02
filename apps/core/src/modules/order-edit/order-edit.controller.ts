import { Body, Controller, Headers, HttpCode, HttpStatus, Post, UnauthorizedException } from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PiiWrite, RequirePermission, User } from '@app/authorization';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import {
  OrderEditApplyRequestDto,
  OrderEditApplyResponseDto,
  OrderEditPreviewRequestDto,
  OrderEditPreviewResponseDto,
} from './dto/order-edit.dto';
import { OrderEditService } from './order-edit.service';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] };

/** CS 주문 편집 관문 — 편집 종류마다 같은 길(미리보기 → 적용)을 지난다. */
@ApiTags('Order Edit')
@Controller('order-edits')
export class OrderEditController {
  constructor(private readonly orderEdits: OrderEditService) {}

  @RequirePermission('order.order.edit')
  @PiiWrite({ fields: ['edit.recipientSnapshot', 'edit.entrancePassword'], rawWith: OPEN_WITH_RECIPIENT })
  @Post('preview')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: '편집 미리보기 — 결과 한 줄들과 적용용 token. 저장하지 않는다' })
  @ApiOkResponse({ type: OrderEditPreviewResponseDto })
  preview(
    @Body() dto: OrderEditPreviewRequestDto,
    @User() user: AuthenticatedUser,
  ): Promise<OrderEditPreviewResponseDto> {
    return this.orderEdits.preview(dto, this.actor(user));
  }

  @RequirePermission('order.order.edit')
  @PiiWrite({ fields: ['edit.recipientSnapshot', 'edit.entrancePassword'], rawWith: OPEN_WITH_RECIPIENT })
  @Post()
  @ApiOperation({ summary: '편집을 적용한다 — 미리보기의 token·사유·Idempotency-Key 헤더가 필요하다' })
  @ApiOkResponse({ type: OrderEditApplyResponseDto })
  @ApiConflictResponse({
    description:
      '`ORDER_EDIT_PREVIEW_STALE` 미리 본 뒤 바뀜 · `ORDER_EDIT_*` 거절 · `FULFILLMENT_IDEMPOTENCY_MISMATCH`',
  })
  apply(
    @Body() dto: OrderEditApplyRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<OrderEditApplyResponseDto> {
    return this.orderEdits.apply(dto, idempotencyKey ?? '', this.actor(user));
  }

  private actor(user: AuthenticatedUser | undefined): ShipmentPlanningActor {
    const id = user?.userId ?? user?.id ?? user?.sub;
    if (!id) throw new UnauthorizedException('Authenticated actor is required');
    return { id, roles: Array.isArray(user?.roles) ? user.roles : [] };
  }
}
