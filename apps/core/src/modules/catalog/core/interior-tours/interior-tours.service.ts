import { Injectable } from '@nestjs/common';
import { DbTransaction } from '../../catalog.types';
import {
  CreateInteriorTourDto,
  InteriorTourCategoryItemDto,
  InteriorTourCategoryResponseDto,
  InteriorTourResponseDto,
  UpdateInteriorTourDto,
} from './dto';
import { InteriorTourManager } from './interior-tour.manager';
import { InteriorTourReader } from './interior-tour.reader';
import { InteriorTourMapper } from './mappers';

@Injectable()
export class InteriorToursService {
  constructor(
    private readonly reader: InteriorTourReader,
    private readonly manager: InteriorTourManager,
  ) {}

  async list(tx?: DbTransaction): Promise<InteriorTourResponseDto[]> {
    return InteriorTourMapper.toDtoArray(await this.reader.findAll(tx));
  }

  async listPublic(tx?: DbTransaction): Promise<InteriorTourResponseDto[]> {
    return InteriorTourMapper.toDtoArray(await this.reader.findPublished(tx));
  }

  async getPublic(id: string, tx?: DbTransaction): Promise<InteriorTourResponseDto> {
    return InteriorTourMapper.toDto(await this.reader.findPublishedById(id, tx));
  }

  async create(dto: CreateInteriorTourDto, actorId?: string, tx?: DbTransaction): Promise<InteriorTourResponseDto> {
    const created = await this.manager.create(dto, actorId, tx);

    return InteriorTourMapper.toDto(await this.reader.findById(created.id, tx));
  }

  async update(
    id: string,
    dto: UpdateInteriorTourDto,
    actorId?: string,
    tx?: DbTransaction,
  ): Promise<InteriorTourResponseDto> {
    await this.manager.update(id, dto, actorId, tx);

    return InteriorTourMapper.toDto(await this.reader.findById(id, tx));
  }

  async reorder(ids: string[], tx?: DbTransaction): Promise<void> {
    return this.manager.reorder(ids, tx);
  }

  async remove(id: string, tx?: DbTransaction): Promise<void> {
    return this.manager.remove(id, tx);
  }

  async listCategories(tx?: DbTransaction): Promise<InteriorTourCategoryResponseDto[]> {
    return InteriorTourMapper.categoryToDtoArray(await this.reader.findCategories(tx));
  }

  async saveCategories(
    items: InteriorTourCategoryItemDto[],
    knownIds: string[],
    tx?: DbTransaction,
  ): Promise<InteriorTourCategoryResponseDto[]> {
    await this.manager.syncCategories(items, knownIds, tx);

    return this.listCategories(tx);
  }
}
