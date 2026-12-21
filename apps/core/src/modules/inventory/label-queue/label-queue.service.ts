import { Injectable } from '@nestjs/common';
import type {
  LabelQueueAddDto,
  LabelQueueAddResultDto,
  LabelQueueConsumeDto,
  LabelQueueConsumeResultDto,
  LabelQueueDeleteDto,
  LabelQueueDeleteResultDto,
  LabelQueueLineDto,
  LabelQueueListDto,
  LabelQueueSort,
} from './label-queue.dto';
import { LabelQueueManager } from './label-queue.manager';
import { LabelQueueReader } from './label-queue.reader';

@Injectable()
export class LabelQueueService {
  constructor(
    private readonly reader: LabelQueueReader,
    private readonly manager: LabelQueueManager,
  ) {}

  async list(sort: LabelQueueSort): Promise<LabelQueueListDto> {
    return { lines: await this.reader.list(sort) };
  }

  add(dto: LabelQueueAddDto): Promise<LabelQueueAddResultDto> {
    return this.manager.add(dto.items);
  }

  setCopies(id: string, copies: number): Promise<LabelQueueLineDto> {
    return this.manager.setCopies(id, copies);
  }

  remove(dto: LabelQueueDeleteDto): Promise<LabelQueueDeleteResultDto> {
    return this.manager.remove(dto);
  }

  consume(dto: LabelQueueConsumeDto): Promise<LabelQueueConsumeResultDto> {
    return this.manager.consume(dto.items);
  }
}
