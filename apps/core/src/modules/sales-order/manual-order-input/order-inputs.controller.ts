import { Body, Controller, Get, Post, Query, UnauthorizedException } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequirePermission, User } from '@app/authorization';
import {
  CreateManualOrderInputBatchDto,
  ManualOrderInputBatchDto,
  OrderInputRoundsDto,
  OrderInputRoundsQueryDto,
  OrderInputSummaryDto,
  OrderInputSummaryQueryDto,
} from './order-inputs.dto';
import { OrderInputsService } from './order-inputs.service';
import { actorNameOf, type TokenUser } from './manual-order-actor';

type AuthenticatedUser = TokenUser & { userId?: string; id?: string; sub?: string };

function actorOf(user: AuthenticatedUser | undefined): string {
  const id = user?.userId ?? user?.id ?? user?.sub;

  if (!id) {
    throw new UnauthorizedException('Authenticated actor is required');
  }

  return id;
}

@ApiTags('Order Inputs')
@Controller('order-inputs')
export class OrderInputsController {
  constructor(private readonly service: OrderInputsService) {}

  @RequirePermission('order.order.write')
  @Post('batches')
  @ApiOperation({ summary: '주문 파일 입력 차수 만들기' })
  @ApiResponse({ status: 201, type: ManualOrderInputBatchDto })
  createBatch(
    @Body() dto: CreateManualOrderInputBatchDto,
    @User() user?: AuthenticatedUser,
  ): Promise<ManualOrderInputBatchDto> {
    return this.service.createBatch(dto, actorOf(user), actorNameOf(user));
  }

  @RequirePermission('order.order.read')
  @Get('rounds')
  @ApiOperation({ summary: '입력일의 차수 목록 (개인정보 없음)' })
  @ApiResponse({ status: 200, type: OrderInputRoundsDto })
  rounds(@Query() query: OrderInputRoundsQueryDto): Promise<OrderInputRoundsDto> {
    return this.service.rounds(query);
  }

  @RequirePermission('order.order.read')
  @Get('summary')
  @ApiOperation({ summary: '주문일의 채널별·판매처별 주문 수와 금액. 취소 주문도 센다 (개인정보 없음)' })
  @ApiResponse({ status: 200, type: OrderInputSummaryDto })
  summary(@Query() query: OrderInputSummaryQueryDto): Promise<OrderInputSummaryDto> {
    return this.service.summary(query.date);
  }
}
