import { Injectable } from '@nestjs/common';
import { CreateCsIntakeDto } from '../dto/create-cs-intake.dto';
import { CsIntakesManager } from './cs-intakes.manager';

@Injectable()
export class CsIntakesService {
  constructor(private readonly manager: CsIntakesManager) {}

  create(dto: CreateCsIntakeDto, actorId: string) {
    return this.manager.create(dto, actorId);
  }
}
