import { Module } from '@nestjs/common';
import { SeasonThemeManager } from './season-theme.manager';
import { SeasonThemeReader } from './season-theme.reader';
import { SeasonThemesController } from './season-themes.controller';
import { SeasonThemesService } from './season-themes.service';

@Module({
  controllers: [SeasonThemesController],
  providers: [SeasonThemesService, SeasonThemeReader, SeasonThemeManager],
})
export class SeasonThemesModule {}
