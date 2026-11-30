import { Injectable } from '@nestjs/common';
import { DeliveryMessagePhraseManager } from './delivery-message-phrase.manager';
import { DeliveryMessageReader } from './delivery-message.reader';
import { DeliveryMessagePhraseDto } from './dto/delivery-message-phrase.dto';
import { DeliveryMessagePageDto } from './dto/delivery-message-response.dto';
import { ListDeliveryMessagesQueryDto } from './dto/list-delivery-messages.dto';

@Injectable()
export class DeliveryMessageService {
  constructor(
    private readonly reader: DeliveryMessageReader,
    private readonly phraseManager: DeliveryMessagePhraseManager,
  ) {}

  list(query: ListDeliveryMessagesQueryDto, canSearchRecipient: boolean): Promise<DeliveryMessagePageDto> {
    return this.reader.list(query, canSearchRecipient);
  }

  listPhrases(): Promise<DeliveryMessagePhraseDto[]> {
    return this.reader.listPhrases();
  }

  createPhrase(phrase: string, createdBy: string | null): Promise<DeliveryMessagePhraseDto> {
    return this.phraseManager.create(phrase, createdBy);
  }

  removePhrase(id: string): Promise<void> {
    return this.phraseManager.remove(id);
  }
}
