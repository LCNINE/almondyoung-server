import { Injectable } from '@nestjs/common';
import { DeliveryMessageReader } from './delivery-message.reader';
import { DeliveryMessagePageDto } from './dto/delivery-message-response.dto';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

@Injectable()
export class DeliveryMessageService {
  constructor(private readonly reader: DeliveryMessageReader) {}

  list(query: ListDeliveryMessagesQueryDto, canSearchRecipient: boolean): Promise<DeliveryMessagePageDto> {
    return this.reader.list(query, canSearchRecipient);
  }
}
