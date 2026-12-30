import { Module } from '@nestjs/common';
import { CustomerPrintFileClient } from '../../../print-order/clients/customer-print-file.client';
import { InteriorQuoteCleaner } from './interior-quote.cleaner';
import { InteriorQuoteManager } from './interior-quote.manager';
import { InteriorTourCategoriesController } from './interior-tour-categories.controller';
import { InteriorTourContactsController } from './interior-tour-contacts.controller';
import { InteriorTourManager } from './interior-tour.manager';
import { InteriorTourReader } from './interior-tour.reader';
import { InteriorToursController } from './interior-tours.controller';
import { InteriorToursService } from './interior-tours.service';
import { StoreInteriorQuotesController } from './store-interior-quotes.controller';

@Module({
  controllers: [
    InteriorToursController,
    InteriorTourCategoriesController,
    InteriorTourContactsController,
    StoreInteriorQuotesController,
  ],
  providers: [
    InteriorToursService,
    InteriorTourReader,
    InteriorTourManager,
    InteriorQuoteManager,
    InteriorQuoteCleaner,
    CustomerPrintFileClient,
  ],
  exports: [InteriorToursService],
})
export class InteriorToursModule {}
