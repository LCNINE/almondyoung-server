import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { OPEN_WITH_RECIPIENT, PermissionCheckpoints, PiiResponse, RequirePermission, User } from '@app/authorization';
import { DeliveryMessageService } from './delivery-message.service';
import { CreateDeliveryMessagePhraseDto, DeliveryMessagePhraseDto } from './dto/delivery-message-phrase.dto';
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

  @RequirePermission('order.order.read')
  @Get('highlight-phrases')
  @ApiOperation({ summary: '강조 문구 목록' })
  @ApiResponse({ status: 200, type: [DeliveryMessagePhraseDto] })
  listPhrases() {
    return this.service.listPhrases();
  }

  @RequirePermission('order.delivery_message_phrase.write')
  @Post('highlight-phrases')
  @ApiOperation({ summary: '강조 문구 추가' })
  @ApiResponse({ status: 201, type: DeliveryMessagePhraseDto })
  createPhrase(@Body() dto: CreateDeliveryMessagePhraseDto, @User() user?: { userId?: string; roles?: string[] }) {
    this.assertCanReadNotes(user?.roles);

    return this.service.createPhrase(dto.phrase, user?.userId ?? null);
  }

  @RequirePermission('order.delivery_message_phrase.write')
  @Delete('highlight-phrases/:id')
  @HttpCode(204)
  @ApiOperation({ summary: '강조 문구 삭제' })
  @ApiResponse({ status: 204 })
  removePhrase(@Param('id', ParseUUIDPipe) id: string, @User() user?: { roles?: string[] }) {
    this.assertCanReadNotes(user?.roles);

    return this.service.removePhrase(id);
  }

  // 문구는 원문으로 판정하므로, 원문을 볼 수 있는 사람만 바꾼다
  private assertCanReadNotes(roles: string[] = []): void {
    const allowed = this.checkpoints.check('order.delivery_message_phrase_write', { roles }, [
      'fulfillment.recipient.read',
    ]);

    if (!allowed) {
      throw new ForbiddenException('강조 문구를 바꾸려면 수령인 정보 보기 권한이 필요합니다.');
    }
  }
}
