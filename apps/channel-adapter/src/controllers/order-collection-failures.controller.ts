import { BadRequestException, Controller, Get, NotFoundException, Param, Post, Query } from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import {
  OrderCollectionFailureListFilter,
  OrderCollectionFailureService,
} from '../services/order-collection/order-collection-failure.service';
import { OrderPollerOrchestrator } from '../services/order-collection/order-poller.orchestrator';
import {
  CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
  COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
  ORDER_COLLECTION_PROCESSING_FAILED,
} from '../services/order-collection/channel-order-provider.interface';
import { RequirePermission, PiiResponse } from '@app/authorization';

@ApiTags('adapter-order-collection-failures')
@Controller('adapter/order-collection-failures')
export class OrderCollectionFailuresController {
  constructor(
    private readonly failures: OrderCollectionFailureService,
    private readonly orderPoller: OrderPollerOrchestrator,
  ) {}

  @PiiResponse({ fields: { 'data[].rawOrder': 'redact' }, subjects: [{ path: 'data[].id', type: 'event_record' }] })
  @RequirePermission('channel.account.read')
  @Get()
  @ApiOperation({ summary: '격리된 주문 수집 실패 목록 조회' })
  @ApiQuery({ name: 'channel', required: false, example: 'medusa' })
  @ApiQuery({
    name: 'reason',
    required: false,
    enum: [
      CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
      COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
      ORDER_COLLECTION_PROCESSING_FAILED,
    ],
  })
  @ApiQuery({
    name: 'status',
    required: false,
    enum: ['quarantined', 'replayed', 'closed_lifecycle', 'closed_already_collected', 'closed_obsolete'],
  })
  @ApiQuery({ name: 'reasons', required: false, description: '쉼표로 구분한 사유 목록. 주면 reason 보다 우선한다' })
  @ApiQuery({ name: 'createdFrom', required: false, description: '격리일 시작(KST, YYYY-MM-DD)' })
  @ApiQuery({ name: 'createdTo', required: false, description: '격리일 끝(KST, YYYY-MM-DD, 그날 포함)' })
  @ApiQuery({ name: 'externalOrderId', required: false, description: '채널 주문번호 정확 일치' })
  @ApiQuery({ name: 'limit', required: false })
  @ApiQuery({ name: 'offset', required: false })
  async list(
    @Query() query: Record<string, unknown>,
    @Query('limit') limit?: string,
    @Query('offset') offset?: string,
  ) {
    const data = await this.failures.list({
      ...parseListFilter(query),
      limit: parseOptionalInt(limit),
      offset: parseOptionalInt(offset),
    });

    return {
      success: true,
      count: data.length,
      data,
      timestamp: new Date().toISOString(),
    };
  }

  @RequirePermission('channel.account.read')
  @Get('count')
  @ApiOperation({ summary: '격리 목록과 같은 조건의 전체 건수' })
  async count(@Query() query: Record<string, unknown>) {
    const total = await this.failures.count(parseListFilter(query));
    return { success: true, data: { total }, timestamp: new Date().toISOString() };
  }

  // `:id` 보다 먼저 선언해야 한다 — 뒤에 두면 'summary' 가 id 로 잡힌다.
  @RequirePermission('channel.account.read')
  @Get('summary')
  @ApiOperation({ summary: '격리 건수 요약 (정체 보드 0단계)' })
  @ApiQuery({ name: 'channel', required: false, example: 'medusa' })
  async summary(@Query('channel') channel?: string) {
    const data = await this.failures.summarizeQuarantined({ channel });
    return { success: true, data, timestamp: new Date().toISOString() };
  }

  @PiiResponse({ fields: { rawOrder: 'redact' }, subjects: [{ param: 'id', type: 'event_record' }], reveal: true })
  @RequirePermission('channel.account.read')
  @Get(':id')
  @ApiOperation({ summary: '격리된 주문 수집 실패 상세 조회' })
  async inspect(@Param('id') id: string) {
    const failure = await this.failures.findById(id);
    if (!failure) {
      throw new NotFoundException(`Order collection failure not found: ${id}`);
    }

    return {
      success: true,
      data: failure,
      replayPath: buildReplayPath(id, failure.status, failure.reason),
      timestamp: new Date().toISOString(),
    };
  }

  @RequirePermission('order.order.write')
  @Post(':id/replay')
  @ApiOperation({ summary: '격리된 주문 수집 실패 재처리' })
  async replay(@Param('id') id: string) {
    const result = await this.orderPoller.replayFailure(id);
    if (!result) {
      throw new NotFoundException(`Order collection failure not found: ${id}`);
    }

    return {
      success: true,
      result,
      timestamp: new Date().toISOString(),
    };
  }
}

const LIST_REASONS: readonly string[] = [
  CHANNEL_PRODUCT_IDENTIFICATION_FAILED,
  COLLECTED_ORDER_MODIFICATION_NOT_ACCEPTED,
  ORDER_COLLECTION_PROCESSING_FAILED,
];

function optionalString(query: Record<string, unknown>, name: string): string | undefined {
  const value = query[name];
  if (value === undefined) return undefined;
  if (typeof value !== 'string') throw new BadRequestException(`${name} must be given once`);

  return value.trim() || undefined;
}

function parseListFilter(query: Record<string, unknown>): OrderCollectionFailureListFilter {
  const reasonsParam = optionalString(query, 'reasons');
  const reasons =
    query.reasons !== undefined
      ? (reasonsParam ?? '')
          .split(',')
          .map((value) => value.trim())
          .filter(Boolean)
      : [optionalString(query, 'reason')].filter((value): value is string => !!value);

  if (query.reasons !== undefined && reasons.length === 0) throw new BadRequestException('reasons is empty');
  const unknown = reasons.find((value) => !LIST_REASONS.includes(value));
  if (unknown) throw new BadRequestException(`unknown reason: ${unknown}`);

  return {
    channel: optionalString(query, 'channel'),
    reasons: reasons.length ? reasons : undefined,
    status: optionalString(query, 'status'),
    createdFrom: parseOptionalDay(optionalString(query, 'createdFrom'), 'createdFrom'),
    createdTo: parseOptionalDay(optionalString(query, 'createdTo'), 'createdTo'),
    externalOrderId: optionalString(query, 'externalOrderId'),
  };
}

function parseOptionalDay(value: string | undefined, name: string): string | undefined {
  if (!value) return undefined;

  const parsed = new Date(`${value}T00:00:00.000Z`);
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== value
  ) {
    throw new BadRequestException(`${name} must be YYYY-MM-DD`);
  }

  return value;
}

function parseOptionalInt(value?: string): number | undefined {
  if (!value) {
    return undefined;
  }
  const parsed = Number.parseInt(value, 10);
  return Number.isNaN(parsed) ? undefined : parsed;
}

/**
 * 운영자에게 줄 다음 행동. **상태를 먼저 본다** — 이미 종결된 행에 "고치고 replay 하라" 를
 * 계속 주면 #647 이 없앤 그 헛수고를 다시 시킨다.
 */
// `status`/`reason` 은 DB 가 varchar 라 행 타입이 `string` 이다. 좁은 유니온으로 받으면
// 호출부에서 캐스팅이 필요해지므로 실제 타입 그대로 받는다.
function buildReplayPath(id: string, status: string, reason: string) {
  if (status !== 'quarantined') {
    return {
      fix: `This failure is closed (${status}). No action is required.`,
      endpoint: null,
    };
  }

  return {
    fix: replayFix(reason),
    endpoint: `POST /adapter/order-collection-failures/${id}/replay`,
  };
}

function replayFix(reason: string): string {
  if (reason === CHANNEL_PRODUCT_IDENTIFICATION_FAILED) {
    return 'Set pimVariantId on the affected Medusa variant metadata, then replay this failure.';
  }
  if (reason === ORDER_COLLECTION_PROCESSING_FAILED) {
    return 'Retried automatically each poll up to 4 attempts. Fix the cause in last_error, then replay this failure.';
  }
  return 'Collected Medusa order changes are not replayable. Handle this as a separate CS/order amendment workflow.';
}
