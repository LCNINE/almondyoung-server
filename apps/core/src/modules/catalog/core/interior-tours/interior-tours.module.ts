import { Module } from '@nestjs/common';
import { InteriorTourCategoriesController } from './interior-tour-categories.controller';
import { InteriorTourManager } from './interior-tour.manager';
import { InteriorTourReader } from './interior-tour.reader';
import { InteriorToursController } from './interior-tours.controller';
import { InteriorToursService } from './interior-tours.service';

@Module({
  controllers: [InteriorToursController, InteriorTourCategoriesController],
  providers: [InteriorToursService, InteriorTourReader, InteriorTourManager],
  exports: [InteriorToursService],
})
export class InteriorToursModule {}
