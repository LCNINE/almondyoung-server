import { Controller, ForbiddenException, Get, Query } from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PermissionCheckpoints, PiiResponse, RequirePermission, User } from '@app/authorization';
import { DeliveryMessageService } from './delivery-message.service';
import { DeliveryMessagePageDto } from './dto/delivery-message-response.dto';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

@ApiTags('Delivery Messages')
@Controller('delivery-messages')
export class DeliveryMessageController {
  constructor(
    private readonly service: DeliveryMessageService,
    private readonly checkpoints: PermissionCheckpoints,
  ) {}

  @PiiResponse({
    fields: {
      'items[].customerName': 'name',
      'items[].recipientName': 'name',
      'items[].note': 'text',
    },
    subjects: [{ path: 'items[].salesOrderId', type: 'sales_order' }],
    rawWithByField: {
      'items[].customerName': OPEN_WITH_RECIPIENT,
      'items[].recipientName': OPEN_WITH_RECIPIENT,
      'items[].note': OPEN_WITH_RECIPIENT,
    },
  })
  @RequirePermission('order.order.read')
  @Get()
  @ApiOperation({ summary: '배송메시지가 있는 주문 목록' })
  @ApiResponse({ status: 200, type: DeliveryMessagePageDto })
  list(@Query() query: ListDeliveryMessagesQueryDto, @User() user?: { roles?: string[] }) {
    // 가려진 이름을 검색 결과로 알아내지 못하게, 수령인 정보 보기 권한으로만 이름을 찾는다
    const canSearchRecipient = this.checkpoints.check(
      'order.delivery_message_recipient_search',
      { roles: user?.roles ?? [] },
      ['fulfillment.recipient.read'],
    );

    if (query.keywordType === 'recipient' && query.keyword?.trim() && !canSearchRecipient) {
      throw new ForbiddenException('수령자로 찾으려면 수령인 정보 보기 권한이 필요합니다.');
    }

    return this.service.list(query, canSearchRecipient);
  }
}
