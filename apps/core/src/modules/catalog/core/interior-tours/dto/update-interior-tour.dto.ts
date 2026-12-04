import { PartialType } from '@nestjs/swagger';
import { CreateInteriorTourDto } from './create-interior-tour.dto';

export class UpdateInteriorTourDto extends PartialType(CreateInteriorTourDto) {}
