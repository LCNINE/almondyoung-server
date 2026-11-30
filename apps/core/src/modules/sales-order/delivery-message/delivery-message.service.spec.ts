import { Test } from '@nestjs/testing';
import { DeliveryMessagePhraseManager } from './delivery-message-phrase.manager';
import { DeliveryMessageReader } from './delivery-message.reader';
import { DeliveryMessageService } from './delivery-message.service';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

describe('DeliveryMessageService', () => {
  it.each([true, false])('수령자 검색 가능 여부(%s)를 그대로 넘긴다', async (canSearchRecipient) => {
    const reader = { list: jest.fn().mockResolvedValue({ items: [] }) };
    const module = await Test.createTestingModule({
      providers: [
        DeliveryMessageService,
        { provide: DeliveryMessageReader, useValue: reader },
        { provide: DeliveryMessagePhraseManager, useValue: {} },
      ],
    }).compile();
    const query = new ListDeliveryMessagesQueryDto();

    await module.get(DeliveryMessageService).list(query, canSearchRecipient);

    expect(reader.list).toHaveBeenCalledWith(query, canSearchRecipient);
  });
});
