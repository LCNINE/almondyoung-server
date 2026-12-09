import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { Public } from '@app/authorization';
import { SearchClickDto } from '../dto/search-click.dto';
import { SearchClickService } from './search-click.service';

@Controller('search/products')
export class SearchClickController {
  constructor(private readonly service: SearchClickService) {}

  @Public()
  @Post('clicks')
  @HttpCode(204)
  record(@Body() dto: SearchClickDto): Promise<void> {
    return this.service.record(dto);
  }
}
