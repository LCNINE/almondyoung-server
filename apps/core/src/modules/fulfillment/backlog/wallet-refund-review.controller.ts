import { ConflictException, Controller, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { RequirePermission } from '@app/authorization';
import { FulfillmentOrderCreationBacklogService } from './fulfillment-order-creation-backlog.service';

/** Wallet 장애로 자동 확인을 멈춘 주문만 담당자가 다시 대기열에 넣는다. */
@ApiTags('Admin - Wallet Fulfillment Review')
@Controller('admin/sales-orders')
export class WalletRefundReviewController {
  constructor(private readonly backlog: FulfillmentOrderCreationBacklogService) {}

  @RequirePermission('order.order.cancel')
  @Post(':salesOrderId/recheck-wallet-refund')
  @ApiOperation({ summary: 'Wallet 확인 대기 주문을 같은 출고 대기열에서 다시 확인' })
  async recheck(@Param('salesOrderId', ParseUUIDPipe) salesOrderId: string) {
    const count = await this.backlog.requeueWalletReview(salesOrderId);
    if (count !== 1) {
      throw new ConflictException(
        '이 주문은 Wallet 수동 확인 대기 상태가 아닙니다. 주문과 출고 상태를 다시 확인하세요.',
      );
    }

    return { status: 'queued' };
  }

  @RequirePermission('order.order.cancel')
  @Post('recheck-wallet-refunds')
  @ApiOperation({ summary: '현재 테넌트의 Wallet 수동 확인 대기 주문 모두 재확인' })
  async recheckAll() {
    const count = await this.backlog.requeueAllWalletReviews();
    return { queued: count };
  }
}
