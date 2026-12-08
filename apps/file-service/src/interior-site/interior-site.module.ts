import { Module } from '@nestjs/common';
import { InteriorSiteController } from './interior-site.controller';
import { InteriorSiteService } from './interior-site.service';
import { SharedModule } from '../shared/shared.module';
import { StorageModule } from '../storage/storage.module';

@Module({
  imports: [SharedModule, StorageModule],
  controllers: [InteriorSiteController],
  providers: [InteriorSiteService],
})
export class InteriorSiteModule {}
