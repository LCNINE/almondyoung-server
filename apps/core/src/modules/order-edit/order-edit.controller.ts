import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Header,
  Headers,
  HttpCode,
  HttpStatus,
  Post,
  Param,
  ParseUUIDPipe,
  UnauthorizedException,
} from '@nestjs/common';
import { ApiConflictResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PiiWrite, RequirePermission, User } from '@app/authorization';
import { ShipmentPlanningActor } from '../fulfillment/dto/shipment-planning.dto';
import {
  OrderEditApplyRequestDto,
  OrderEditApplyResponseDto,
  OrderEditOutcomeRequestDto,
  OrderEditOutcomeResponseDto,
  OrderEditPreviewRequestDto,
  OrderEditPreviewResponseDto,
} from './dto/order-edit.dto';
import { OrderEditService } from './order-edit.service';
import { OrderEditOutcomeReader } from './order-edit-outcome.reader';
import { OrderActionReadinessReader, type OrderActionReadinessResponse } from './order-action-readiness.reader';

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] };

/** CS 주문 편집 관문 — 편집 종류마다 같은 길(미리보기 → 적용)을 지난다. */
@ApiTags('Order Edit')
@Controller('order-edits')
export class OrderEditController {
  constructor(
    private readonly orderEdits: OrderEditService,
    private readonly outcomes: OrderEditOutcomeReader,
    private readonly readiness: OrderActionReadinessReader,
  ) {}

  @RequirePermission('order.order.read')
  @Get(':salesOrderId/readiness')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '주문 작업의 현재 시작 가능 여부를 읽는다. 적용 때 다시 판정한다' })
  @ApiOkResponse({ description: '작업별 can_start·blocked·hidden, 사유 코드, 부족한 권한' })
  readinessForOrder(
    @Param('salesOrderId', new ParseUUIDPipe()) salesOrderId: string,
    @User() user: AuthenticatedUser,
  ): Promise<OrderActionReadinessResponse> {
    return this.readiness.read(salesOrderId, this.actor(user));
  }

  @RequirePermission('order.order.edit')
  @Post('outcome')
  @HttpCode(HttpStatus.OK)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: '응답 유실 뒤 같은 키의 주문 편집 결과를 최소 상태로 확인한다' })
  @ApiOkResponse({ type: OrderEditOutcomeResponseDto })
  outcome(
    @Body() dto: OrderEditOutcomeRequestDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<OrderEditOutcomeResponseDto> {
    const key = idempotencyKey?.trim();
    if (!key || key.length > 255) throw new BadRequestException('Idempotency-Key header is required');

    return this.outcomes.read({ ...dto, idempotencyKey: key }, this.actor(user));
  }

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
