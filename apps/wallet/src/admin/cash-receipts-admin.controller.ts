import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { WalletAdminAuth } from '../wallet-admin-auth.decorator';
import { CashReceiptsService } from '../cash-receipts/cash-receipts.service';
import { CashReceiptResponseDto, IssueCashReceiptDto } from '../cash-receipts/dto';
import { CashReceipt } from '../types';
import { RequirePermission } from '@app/authorization';
import {
  CashReceiptAttentionItem,
  CashReceiptAuditRetryResult,
  CashReceiptRetryResult,
  isCashReceiptAttentionReason,
} from '../cash-receipts/hyosung/hyosung-cash-receipt.manager';

/**
 * 관리자용 현금영수증 API. 고객 셀프 발급(v1/cash-receipts)과 달리 소유권 스코프가 없어
 * 임의 주문에 대해 조회/발급할 수 있다. 발급 검증(결제완료·무통장·이중발급 방지)은 동일하게 적용됨.
 */
@ApiTags('Admin CashReceipts')
@WalletAdminAuth()
@Controller('v1/admin/cash-receipts')
export class CashReceiptsAdminController {
  constructor(private readonly service: CashReceiptsService) {}

  @RequirePermission('payment.payment.read')
  @Get()
  @ApiOperation({ summary: '주문의 현금영수증 조회 (관리자)' })
  async list(@Query('intentId') intentId: string): Promise<CashReceiptResponseDto[]> {
    const receipts = await this.service.findByIntentForAdmin(intentId);
    return receipts.map((r) => this.toResponse(r));
  }

  @RequirePermission('payment.payment.write')
  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: '현금영수증 발급 (관리자)' })
  async issue(@Body() dto: IssueCashReceiptDto): Promise<CashReceiptResponseDto> {
    const receipt = await this.service.issueAsAdmin(dto);
    return this.toResponse(receipt);
  }

  @RequirePermission('payment.payment.read')
  @Get('attention')
  @ApiOperation({ summary: '효성 현금영수증 확인 필요 목록 (관리자)' })
  async listAttention(
    @Query('reason') reason?: string,
  ): Promise<{ data: CashReceiptAttentionItem[]; lastAuditAt: string | null }> {
    if (reason !== undefined && !isCashReceiptAttentionReason(reason)) {
      throw new BadRequestException(`Unknown attention reason: ${reason}`);
    }

    return this.service.listHyosungAttention(reason);
  }

  @RequirePermission('payment.payment.read')
  @Get('attention/count')
  @ApiOperation({ summary: '효성 현금영수증 확인 필요 건수 (관리자)' })
  async countAttention(): Promise<{ count: number }> {
    return this.service.countHyosungAttention();
  }

  @RequirePermission('payment.payment.write')
  @Post('audits/:providerReceiptId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: '효성 현금영수증 대사 발견 다시 맞추기 (관리자)' })
  async retryAudit(@Param('providerReceiptId') providerReceiptId: string): Promise<CashReceiptAuditRetryResult> {
    return this.service.retryHyosungAudit(providerReceiptId);
  }

  @RequirePermission('payment.payment.write')
  @Post(':receiptId/retry')
  @HttpCode(200)
  @ApiOperation({ summary: '효성 현금영수증 다시 맞추기 (관리자)' })
  async retry(@Param('receiptId', ParseUUIDPipe) receiptId: string): Promise<CashReceiptRetryResult> {
    return this.service.retryHyosungReceipt(receiptId);
  }

  private toResponse(r: CashReceipt): CashReceiptResponseDto {
    return {
      id: r.id,
      intentId: r.intentId,
      type: r.type,
      status: r.status,
      amount: r.amount,
      currency: r.currency,
      receiptUrl: r.receiptUrl,
      issueNumber: r.issueNumber,
      errorMessage: r.errorMessage,
      createdAt: r.createdAt,
    };
  }
}
