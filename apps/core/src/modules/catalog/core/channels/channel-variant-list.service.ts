import { Injectable } from '@nestjs/common';
import { ChannelVariantListReader } from './channel-variant-list.reader';
import { ChannelVariantListQueryDto, ChannelVariantListResponseDto } from './dto';

@Injectable()
export class ChannelVariantListService {
  constructor(private readonly reader: ChannelVariantListReader) {}

  list(query: ChannelVariantListQueryDto): Promise<ChannelVariantListResponseDto> {
    return this.reader.list(query);
  }
}
