import {
  BadRequestException,
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UnauthorizedException,
} from '@nestjs/common';
import {
  OPEN_WITH_RECIPIENT,
  PermissionCheckpoints,
  PiiResponse,
  PiiResponseSpec,
  RequirePermission,
  User,
} from '@app/authorization';
import {
  BulkShipmentIdsDto,
  OutboundPreparationCountsDto,
  OutboundPreparationCountsQueryDto,
  OutboundPreparationPage,
  OutboundPreparationQueryDto,
  OutboundPreparationSearchDto,
  OutboundPreparationSummaryDto,
} from '../dto/outbound-preparation.dto';
import { ShipmentPlanningActor } from '../dto/shipment-planning.dto';
import { BulkShipmentResult, PreparationWaybillResult } from './bulk-shipment-result';
import { OutboundPreparationService } from './outbound-preparation.service';

function pageOf(query: OutboundPreparationQueryDto): OutboundPreparationPage {
  return {
    bucket: query.bucket,
    offset: query.offset,
    holders: query.holders,
    orderedFrom: query.orderedFrom,
    orderedTo: query.orderedTo,
    channels: query.channels,
    kind: query.kind,
  };
}

type AuthenticatedUser = { id?: string; userId?: string; sub?: string; roles?: string[] } | undefined;

// 내역과 검색이 같은 응답을 준다
const PREPARATION_PII: PiiResponseSpec = {
  fields: {
    'buckets[].shipments[].recipient.name': 'name',
    'buckets[].shipments[].mergeGroup.recipientName': 'name',
    'buckets[].shipments[].mergeGroup.phone': 'phone',
    'buckets[].shipments[].mergeGroup.roadAddress': 'address',
  },
  subjects: [
    { path: 'buckets[].shipments[].recipient.shipmentId', type: 'shipment' },
    { path: 'buckets[].shipments[].mergeGroup.shipmentId', type: 'shipment' },
  ],
  rawWithByField: {
    'buckets[].shipments[].recipient.name': OPEN_WITH_RECIPIENT,
    'buckets[].shipments[].mergeGroup.recipientName': OPEN_WITH_RECIPIENT,
    'buckets[].shipments[].mergeGroup.phone': OPEN_WITH_RECIPIENT,
    'buckets[].shipments[].mergeGroup.roadAddress': OPEN_WITH_RECIPIENT,
  },
};

@Controller()
export class OutboundPreparationController {
  constructor(
    private readonly service: OutboundPreparationService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @PiiResponse(PREPARATION_PII)
  @RequirePermission('fulfillment.shipment.read')
  @Get('outbound-preparation')
  summarize(@Query() query: OutboundPreparationQueryDto): Promise<OutboundPreparationSummaryDto> {
    return this.service.summarize(query.warehouseId, pageOf(query));
  }

  @PiiResponse(PREPARATION_PII)
  @RequirePermission('fulfillment.shipment.read')
  @Post('outbound-preparation/search')
  @HttpCode(200)
  search(
    @Body() dto: OutboundPreparationSearchDto,
    @User() user: AuthenticatedUser,
  ): Promise<OutboundPreparationSummaryDto> {
    const searchesRecipient = this.checkpoints.check(
      'fulfillment.preparation_recipient_search',
      { roles: user?.roles ?? [] },
      OPEN_WITH_RECIPIENT,
    );

    return this.service.summarize(dto.warehouseId, {
      ...pageOf(dto),
      search: { keyword: dto.keyword, searchesRecipient },
    });
  }

  // 수령인을 담지 않으므로 PII 선언이 없다
  @RequirePermission('fulfillment.shipment.read')
  @Get('outbound-preparation/counts')
  countBuckets(@Query() query: OutboundPreparationCountsQueryDto): Promise<OutboundPreparationCountsDto> {
    return this.service.countBuckets(query.warehouseId);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('outbound-preparation/plans')
  planMany(
    @Body() dto: BulkShipmentIdsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<BulkShipmentResult> {
    const { key, actor } = this.command(idempotencyKey, user);

    return this.service.planMany(dto.shipmentIds, key, actor);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('outbound-preparation/waybills')
  issueWaybills(
    @Body() dto: BulkShipmentIdsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<PreparationWaybillResult[]> {
    const { key, actor } = this.command(idempotencyKey, user);

    return this.service.issueWaybills(dto.shipmentIds, key, actor);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('outbound-preparation/batches/:batchId/shipments')
  addManyToBatch(
    @Param('batchId', new ParseUUIDPipe()) batchId: string,
    @Body() dto: BulkShipmentIdsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<BulkShipmentResult> {
    const { key, actor } = this.command(idempotencyKey, user);

    return this.service.addManyToBatch(batchId, dto.shipmentIds, key, actor);
  }

  @RequirePermission('fulfillment.warehouse.operate')
  @Post('outbound-preparation/unreserved-splits')
  splitManyUnreserved(
    @Body() dto: BulkShipmentIdsDto,
    @Headers('idempotency-key') idempotencyKey: string | undefined,
    @User() user: AuthenticatedUser,
  ): Promise<BulkShipmentResult> {
    const { key, actor } = this.command(idempotencyKey, user);

    return this.service.splitManyUnreserved(dto.shipmentIds, key, actor);
  }

  // 경계 검사(헤더·로그인)는 네 쓰기 라우트가 같다 — 상자별 키는 Manager 가 `<key>:<shipmentId>` 로 만든다.
  private command(
    idempotencyKey: string | undefined,
    user: AuthenticatedUser,
  ): { key: string; actor: ShipmentPlanningActor } {
    if (!idempotencyKey?.trim()) {
      throw new BadRequestException({
        code: 'FULFILLMENT_IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key 헤더가 필요해요',
      });
    }

    const id = user?.userId ?? user?.id ?? user?.sub;

    if (!id) {
      throw new UnauthorizedException('로그인이 필요해요');
    }

    return { key: idempotencyKey, actor: { id, roles: Array.isArray(user?.roles) ? user.roles : [] } };
  }
}
