import { Module } from '@nestjs/common';
import { ProductMatchingModule } from '../../product-matching/product-matching.module';
import { OrderStepsController } from './order-steps.controller';
import { OrderStepsReader } from './order-steps.reader';
import { OrderStepsService } from './order-steps.service';

@Module({
  imports: [ProductMatchingModule],
  controllers: [OrderStepsController],
  providers: [OrderStepsService, OrderStepsReader],
})
export class OrderStepsModule {}
