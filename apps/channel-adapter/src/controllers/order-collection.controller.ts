import { BadRequestException, Controller, Get, HttpCode, HttpStatus, Param, Post, UseFilters } from '@nestjs/common';
import { ApiAcceptedResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import { GlobalExceptionFilter } from '@app/shared';
import { OrderCollectionRunService } from '../services/order-collection/order-collection-run.service';
import {
  ChannelOrderCollectionStatus,
  ORDER_COLLECTION_STATUSES,
  OrderCollectionStatus,
} from '../services/order-collection/order-collection-status.reader';
import { ChannelRunStart } from '../services/order-collection/order-poller.orchestrator';
import { CycleStartedBy, userStarterOf } from '../services/order-collection/cycle-starter';
import { isSyncableChannel, SYNCABLE_CHANNELS, SyncableChannel } from '../services/order-collection/syncable-channels';

export class ChannelOrderCollectionStatusDto implements ChannelOrderCollectionStatus {
  @ApiProperty({ enum: SYNCABLE_CHANNELS })
  channel!: SyncableChannel;

  @ApiProperty({ type: Boolean, nullable: true, description: '활성 여부를 확인하지 못했으면 null' })
  active!: boolean | null;

  @ApiProperty()
  running!: boolean;

  @ApiProperty({ type: String, nullable: true, format: 'date-time', description: '마지막으로 확인한 시각' })
  lastRunAt!: string | null;

  @ApiProperty({
    type: String,
    nullable: true,
    format: 'date-time',
    description: '마지막 주기가 성공이면 그 시각, 아니면 알 수 없어 null',
  })
  lastSuccessAt!: string | null;

  @ApiProperty({ enum: ORDER_COLLECTION_STATUSES })
  status!: OrderCollectionStatus;

  @ApiProperty({ type: String, nullable: true, description: '오류 원문이 아니라 정해진 안내 문구' })
  lastErrorMessage!: string | null;

  @ApiProperty({ description: '사람이 처리해야 하는 격리 건수' })
  quarantined!: number;
}

export class OrderCollectionStatusResponseDto {
  @ApiProperty({ type: [ChannelOrderCollectionStatusDto] })
  data!: ChannelOrderCollectionStatusDto[];
}

export class OrderCollectionStartedByDto {
  @ApiProperty({ enum: ['user', 'cron'] })
  kind!: 'user' | 'cron';

  @ApiProperty({ required: false, description: 'kind 가 user 일 때 시작한 사람 이름' })
  name?: string;
}

export class OrderCollectionRunResponseDto {
  @ApiProperty({ enum: SYNCABLE_CHANNELS })
  channel!: SyncableChannel;

  @ApiProperty({ enum: ['accepted', 'already_running'] })
  result!: ChannelRunStart['result'];

  @ApiProperty({
    required: false,
    type: String,
    format: 'date-time',
    description: 'already_running 일 때 돌고 있는 주기의 시작 시각. 모르면 빠진다',
  })
  runningSince?: string;

  @ApiProperty({ required: false, type: OrderCollectionStartedByDto, description: 'already_running 일 때 시작한 쪽' })
  startedBy?: CycleStartedBy;
}

@ApiTags('adapter-order-collection')
@UseFilters(GlobalExceptionFilter)
@Controller('adapter/order-collection')
export class OrderCollectionController {
  constructor(private readonly service: OrderCollectionRunService) {}

  @RequirePermission('order.order.read')
  @Get('status')
  @ApiOperation({ summary: '채널별 주문 수집 상태' })
  @ApiOkResponse({ type: OrderCollectionStatusResponseDto })
  async status(): Promise<OrderCollectionStatusResponseDto> {
    return { data: await this.service.listStatus() };
  }

  @RequirePermission('order.order.write')
  @Post(':channel/run')
  @HttpCode(HttpStatus.ACCEPTED)
  @ApiOperation({ summary: '채널 하나의 주문 수집을 지금 한 주기 돌린다. 결과는 status 로 확인한다' })
  @ApiAcceptedResponse({ type: OrderCollectionRunResponseDto })
  async run(@Param('channel') channel: string, @User() user: unknown): Promise<OrderCollectionRunResponseDto> {
    if (!isSyncableChannel(channel)) {
      throw new BadRequestException(`Unsupported channel: ${channel}`);
    }

    const start = await this.service.start(channel, userStarterOf(isRecord(user) ? user : {}));

    if (start.result === 'accepted' || !start.running) {
      return { channel, result: start.result };
    }

    return {
      channel,
      result: start.result,
      runningSince: start.running.runningSince.toISOString(),
      startedBy: start.running.startedBy,
    };
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
