import {
  BadRequestException,
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Query,
  Req,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PaymentIntentsService } from './payment-intents.service';
import { RefundsService } from '../refunds/refunds.service';
import {
  CancelPaymentIntentDto,
  ConfirmPaymentIntentDto,
  CreatePaymentIntentDto,
  PaymentIntentResponseDto,
  RecordSettledManualRefundDto,
  RecordSettledManualRefundResponseDto,
  RefundByIntentDto,
  RefundByIntentResponseDto,
  TossApproveDto,
} from './dto';
import { RefundListItemDto } from '../refunds/dto';
import { toRefundResponse, toRefundListItem } from '../refunds/refund-response';
import { AuthenticatedRequest } from '../wallet.module';
import { WalletJwtAuth } from '../wallet-auth.decorator';
import { KeyAuthRoute, StoreRoute } from '@app/authorization';
import { TossApiClient } from '../providers/toss/toss-api.client';
import { tossBrandPayCustomerKey } from '../providers/toss/toss-brandpay-customer-key';

@ApiTags('Payment Intents')
@Controller('v1/payment-intents')
export class PaymentIntentsController {
  constructor(
    private readonly service: PaymentIntentsService,
    private readonly refundsService: RefundsService,
    private readonly tossApi: TossApiClient,
  ) {}

  @KeyAuthRoute()
  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'Create a payment intent (API-key authenticated, merchant backend)' })
  async create(
    @Body() dto: CreatePaymentIntentDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaymentIntentResponseDto> {
    // This endpoint is API-key gated; userId comes from the request body (trusted server)
    const intent = await this.service.create(dto);
    return this.toResponse(intent);
  }

  // 주의: 정적 경로는 `:id` 동적 경로보다 먼저 선언해야 매칭 충돌이 없다.
  @KeyAuthRoute()
  @Get('by-idempotency-key')
  @ApiOperation({ summary: 'Look up a payment intent by billing idempotency key (API-key, server-to-server)' })
  async findByIdempotencyKey(@Query('key') key: string): Promise<PaymentIntentResponseDto> {
    if (!key) {
      throw new BadRequestException({ error: 'BAD_REQUEST', message: 'key query param is required' });
    }
    const intent = await this.service.findByIdempotencyKey(key);
    if (!intent) {
      throw new NotFoundException({
        error: 'INTENT_NOT_FOUND',
        message: `No payment intent for idempotencyKey: ${key}`,
      });
    }
    return this.toResponse(intent);
  }

  @StoreRoute()
  @Get(':id')
  @WalletJwtAuth()
  @ApiOperation({ summary: 'Get a payment intent' })
  async findOne(@Param('id') id: string, @Req() req: AuthenticatedRequest): Promise<PaymentIntentResponseDto> {
    const intent = await this.service.findByIdOrThrow(id);
    // 고객은 자기 결제 건과 아직 주인이 없는 건(결제창 첫 진입)만 본다. 머천트 키 호출은 그대로다.
    if (req.jwtUserId && intent.userId !== null && intent.userId !== req.jwtUserId) {
      throw new NotFoundException({ error: 'INTENT_NOT_FOUND', message: `Payment intent not found: ${id}` });
    }
    return this.toResponse(intent);
  }

  @StoreRoute()
  @Get(':id/deposit-account')
  @WalletJwtAuth()
  @ApiOperation({ summary: '무통장(가상계좌) 입금 안내 계좌 조회 (고객)' })
  async depositAccount(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    if (!req.jwtUserId) throw new ForbiddenException('JWT authentication required');
    return this.service.getBankTransferDepositAccount(id, req.jwtUserId);
  }

  @StoreRoute()
  @Get(':id/payment-methods')
  @WalletJwtAuth()
  @ApiOperation({ summary: '결제에 쓰인 결제수단 종류 조회 (고객)' })
  async paymentMethods(@Param('id') id: string, @Req() req: AuthenticatedRequest) {
    if (!req.jwtUserId) throw new ForbiddenException('JWT authentication required');
    const types = await this.service.getPaymentMethodTypes(id, req.jwtUserId);
    if (!types) throw new NotFoundException('결제를 찾을 수 없습니다.');

    return { types };
  }

  @StoreRoute()
  @Post(':id/confirm')
  @HttpCode(200)
  @WalletJwtAuth()
  @ApiOperation({ summary: 'Confirm a payment intent with a payment method' })
  async confirm(
    @Param('id') id: string,
    @Body() dto: ConfirmPaymentIntentDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaymentIntentResponseDto> {
    if (req.jwtUserId) {
      await this.claimOrVerify(id, req.jwtUserId);
    }

    const { nextAction } = await this.service.confirm(id, dto);
    const updated = await this.service.findByIdOrThrow(id);
    return this.toResponse(updated, nextAction);
  }

  @StoreRoute()
  @Post(':id/brandpay-authorize')
  @HttpCode(204)
  @WalletJwtAuth()
  @ApiOperation({ summary: 'Exchange a BrandPay authorization code for the intent owner' })
  async authorizeBrandPay(
    @Param('id') id: string,
    @Body() body: { code?: string; customerKey?: string },
    @Req() req: AuthenticatedRequest,
  ): Promise<void> {
    if (!req.jwtUserId || body.customerKey !== tossBrandPayCustomerKey(req.jwtUserId)) {
      throw new ForbiddenException({ error: 'BRANDPAY_CUSTOMER_MISMATCH' });
    }
    if (!body.code || typeof body.code !== 'string') {
      throw new BadRequestException({ error: 'BRANDPAY_CODE_REQUIRED' });
    }
    if (!process.env.TOSS_WIDGET_SECRET_KEY) {
      throw new BadRequestException({ error: 'TOSS_WIDGET_NOT_CONFIGURED' });
    }
    await this.claimOrVerify(id, req.jwtUserId);
    const result = await this.tossApi.issueBrandPayAccessToken(body.code, body.customerKey);
    if (!result.ok) {
      throw new BadRequestException({ error: result.error.code, message: result.error.message });
    }
  }

  @KeyAuthRoute()
  @Post(':id/toss-approve')
  @HttpCode(200)
  @ApiOperation({ summary: 'Approve Toss payment after checkout (API-key authenticated)' })
  async tossApprove(@Param('id') id: string, @Body() dto: TossApproveDto): Promise<PaymentIntentResponseDto> {
    await this.service.tossApprove(id, dto);
    const updated = await this.service.findByIdOrThrow(id);
    return this.toResponse(updated);
  }

  @KeyAuthRoute()
  @Post(':id/finalize-approval')
  @HttpCode(200)
  @ApiOperation({
    summary: 'Finalize a staged PG approval after the order was created (API-key, Medusa 전용)',
    description:
      '지연 승인(deferred approval) 모드 intent 의 적재된 승인 파라미터로 실제 PG 승인을 수행한다. ' +
      '주문 생성 + 재고예약이 끝난 뒤에만 호출되므로, 이 호출 전에 워크플로가 실패하면 고객 돈은 움직이지 않는다.',
  })
  async finalizeApproval(@Param('id') id: string): Promise<PaymentIntentResponseDto> {
    await this.service.finalizeDeferredApproval(id);
    const updated = await this.service.findByIdOrThrow(id);
    return this.toResponse(updated);
  }

  @KeyAuthRoute()
  @Post(':id/capture')
  @HttpCode(200)
  @ApiOperation({ summary: 'Capture an authorized payment intent (API-key authenticated, merchant backend)' })
  async capture(@Param('id') id: string): Promise<PaymentIntentResponseDto> {
    await this.service.capture(id);
    const intent = await this.service.findByIdOrThrow(id);
    return this.toResponse(intent);
  }

  @StoreRoute()
  @Post(':id/cancel')
  @HttpCode(200)
  @WalletJwtAuth()
  @ApiOperation({ summary: 'Cancel a payment intent' })
  async cancel(
    @Param('id') id: string,
    @Body() dto: CancelPaymentIntentDto,
    @Req() req: AuthenticatedRequest,
  ): Promise<PaymentIntentResponseDto> {
    if (req.jwtUserId) {
      await this.claimOrVerify(id, req.jwtUserId);
    }

    await this.service.cancel(id, req.jwtUserId ? undefined : dto?.orderRejection);
    const updated = await this.service.findByIdOrThrow(id);
    return this.toResponse(updated);
  }

  @StoreRoute()
  @Post(':id/abandon')
  @HttpCode(200)
  @WalletJwtAuth()
  @ApiOperation({ summary: 'Abandon an in-flight checkout action (soft reset to CREATED)' })
  async abandon(@Param('id') id: string, @Req() req: AuthenticatedRequest): Promise<PaymentIntentResponseDto> {
    if (req.jwtUserId) {
      await this.claimOrVerify(id, req.jwtUserId);
    }

    await this.service.abandon(id);
    const updated = await this.service.findByIdOrThrow(id);
    return this.toResponse(updated);
  }

  @KeyAuthRoute()
  @Post(':id/refund')
  @HttpCode(200)
  @ApiOperation({ summary: 'Refund a payment intent (API-key authenticated)' })
  async refund(@Param('id') id: string, @Body() dto: RefundByIntentDto): Promise<RefundByIntentResponseDto> {
    await this.service.findByIdOrThrow(id);
    const refunds = await this.refundsService.createByIntent(id, dto);
    return { intentId: id, refunds: refunds.map((r) => toRefundResponse(r)) };
  }

  @KeyAuthRoute()
  @Post(':id/refund/manual-settled')
  @HttpCode(200)
  @ApiOperation({ summary: 'Record and confirm a refund the operator already transferred (CMS only, API-key)' })
  async recordSettledManualRefund(
    @Param('id') id: string,
    @Body() dto: RecordSettledManualRefundDto,
  ): Promise<RecordSettledManualRefundResponseDto> {
    await this.service.findByIdOrThrow(id);
    const result = await this.refundsService.recordSettledManualRefund(id, dto);

    return { recorded: result.recorded, refunds: result.refunds.map((r) => toRefundResponse(r)) };
  }

  @KeyAuthRoute()
  @Get(':id/refunds')
  @ApiOperation({
    summary: 'List refunds of a payment intent (API-key, server-to-server)',
    description: '상태 무관 전부, 만든 순서. 채널 취소 정산 직전 Medusa 가 장부를 맞출 때 읽는다.',
  })
  async listRefunds(@Param('id') id: string): Promise<RefundListItemDto[]> {
    await this.service.findByIdOrThrow(id);
    const refunds = await this.refundsService.listByIntent(id);
    return refunds.map(toRefundListItem);
  }

  @KeyAuthRoute()
  @Get(':id/refundability')
  @ApiOperation({
    summary: 'Check whether an intent can be refunded and by which route (API-key, server-to-server)',
    description:
      '멤버십 해지 화면·관리자 강제취소가 "환불됩니다" 를 안내하기 전에 확인하는 길목. ' +
      'autoRefundSupported=false 면 PG 환불 API 가 없는 수단(효성 CMS)이라 관리자 수동 송금만 가능하다.',
  })
  async refundability(@Param('id') id: string) {
    await this.service.findByIdOrThrow(id);
    return this.refundsService.getRefundability(id);
  }

  // userId가 null이면 atomic claim, 이미 설정됐으면 소유권 검증
  private async claimOrVerify(intentId: string, jwtUserId: string): Promise<void> {
    const intent = await this.service.findByIdOrThrow(intentId);
    if (intent.userId === null) {
      const claimed = await this.service.claimIntent(intentId, jwtUserId);
      // 동시 요청이 먼저 claim한 경우 재조회 후 소유권 체크
      if (!claimed) {
        const latest = await this.service.findByIdOrThrow(intentId);
        if (latest.userId !== jwtUserId) {
          throw new ForbiddenException({ error: 'FORBIDDEN', message: 'Access denied' });
        }
      }
    } else if (intent.userId !== jwtUserId) {
      throw new ForbiddenException({ error: 'FORBIDDEN', message: 'Access denied' });
    }
  }

  private toResponse(
    intent: {
      id: string;
      clientSecret: string;
      status: string;
      payableAmount: number;
      currency: string;
      userId: string | null;
      returnUrl: string | null;
      expiresAt: Date;
      metadata: Record<string, unknown>;
      createdAt: Date;
      items?: {
        id: string;
        lineId: string;
        name: string;
        itemType: string | null;
        unitPrice: number;
        quantity: number;
        baseAmount: number;
        itemDiscountPerUnitTotal: number;
        itemDiscountFlatTotal: number;
        payableAmount: number;
        discounts: {
          id: string;
          kind: string;
          amount: number;
          name: string | null;
          discountRefId: string | null;
        }[];
      }[];
      orderDiscounts?: {
        id: string;
        kind: string;
        amount: number;
        name: string | null;
        discountRefId: string | null;
      }[];
    },
    nextAction?: Record<string, unknown>,
  ): PaymentIntentResponseDto {
    return {
      id: intent.id,
      clientSecret: intent.clientSecret,
      status: intent.status as any,
      payableAmount: intent.payableAmount,
      currency: intent.currency,
      userId: intent.userId,
      returnUrl: intent.returnUrl,
      expiresAt: intent.expiresAt,
      metadata: intent.metadata,
      createdAt: intent.createdAt,
      ...(intent.items && intent.items.length > 0
        ? {
            items: intent.items.map((item) => ({
              id: item.id,
              lineId: item.lineId,
              name: item.name,
              itemType: item.itemType,
              unitPrice: item.unitPrice,
              quantity: item.quantity,
              baseAmount: item.baseAmount,
              itemDiscountPerUnitTotal: item.itemDiscountPerUnitTotal,
              itemDiscountFlatTotal: item.itemDiscountFlatTotal,
              payableAmount: item.payableAmount,
              discounts: item.discounts.map((d) => ({
                id: d.id,
                kind: d.kind,
                amount: d.amount,
                name: d.name,
                discountRefId: d.discountRefId,
              })),
            })),
          }
        : {}),
      ...(intent.orderDiscounts && intent.orderDiscounts.length > 0
        ? {
            orderDiscounts: intent.orderDiscounts.map((d) => ({
              id: d.id,
              kind: d.kind,
              amount: d.amount,
              name: d.name,
              discountRefId: d.discountRefId,
            })),
          }
        : {}),
      ...(nextAction !== undefined ? { nextAction } : {}),
    };
  }
}
