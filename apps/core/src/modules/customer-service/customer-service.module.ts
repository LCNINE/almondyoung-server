import { Module } from '@nestjs/common';
import { CsCasesController } from './controllers/cs-cases.controller';
import { CsIntakesController } from './controllers/cs-intakes.controller';
import { CsCaseCommentsController } from './controllers/cs-case-comments.controller';
import { CsCaseLabelsController } from './controllers/cs-case-labels.controller';
import { CsLabelsController } from './controllers/cs-labels.controller';
import { OrderContactsController } from './controllers/order-contacts.controller';
import { CsCasesService } from './services/cs-cases.service';
import { CsCaseSearchReader } from './services/cs-case-search.reader';
import { CsCaseSearchService } from './services/cs-case-search.service';
import { CsIntakesService } from './services/cs-intakes.service';
import { CsIntakesManager } from './services/cs-intakes.manager';
import { SharedModule } from '../inventory/shared/shared.module';
import { CsCommentsService } from './services/cs-comments.service';
import { CsLabelsService } from './services/cs-labels.service';
import { OrderContactsManager } from './services/order-contacts.manager';
import { OrderContactsReader } from './services/order-contacts.reader';
import { OrderContactsService } from './services/order-contacts.service';

@Module({
  imports: [SharedModule],
  controllers: [
    CsCasesController,
    CsIntakesController,
    CsCaseCommentsController,
    CsCaseLabelsController,
    CsLabelsController,
    OrderContactsController,
  ],
  providers: [
    CsCasesService,
    CsCaseSearchReader,
    CsCaseSearchService,
    CsIntakesService,
    CsIntakesManager,
    CsCommentsService,
    CsLabelsService,
    OrderContactsManager,
    OrderContactsReader,
    OrderContactsService,
  ],
  exports: [CsCasesService, CsCommentsService, CsLabelsService],
})
export class CustomerServiceModule {}
