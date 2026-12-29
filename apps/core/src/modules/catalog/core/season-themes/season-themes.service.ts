import { Injectable } from '@nestjs/common';
import { DbTransaction } from '../../catalog.types';
import { CreateSeasonThemeDto, SeasonThemePublicDto, SeasonThemeResponseDto, UpdateSeasonThemeDto } from './dto';
import { SeasonThemeManager } from './season-theme.manager';
import { SeasonThemeMapper } from './season-theme.mapper';
import { SeasonThemeReader } from './season-theme.reader';

@Injectable()
export class SeasonThemesService {
  constructor(
    private readonly reader: SeasonThemeReader,
    private readonly manager: SeasonThemeManager,
  ) {}

  async create(dto: CreateSeasonThemeDto, actorId?: string, tx?: DbTransaction): Promise<SeasonThemeResponseDto> {
    return SeasonThemeMapper.toDto(await this.manager.create(dto, actorId, tx));
  }

  async list(tx?: DbTransaction): Promise<SeasonThemeResponseDto[]> {
    return (await this.reader.findAll(tx)).map((theme) => SeasonThemeMapper.toDto(theme));
  }

  async listPublic(tx?: DbTransaction): Promise<SeasonThemePublicDto[]> {
    return (await this.reader.findPublic(new Date(), tx)).map((theme) => SeasonThemeMapper.toPublicDto(theme));
  }

  async update(
    id: string,
    dto: UpdateSeasonThemeDto,
    actorId?: string,
    tx?: DbTransaction,
  ): Promise<SeasonThemeResponseDto> {
    return SeasonThemeMapper.toDto(await this.manager.update(id, dto, actorId, tx));
  }

  async remove(id: string, actorId?: string, tx?: DbTransaction): Promise<void> {
    return this.manager.softDelete(id, actorId, tx);
  }
}
