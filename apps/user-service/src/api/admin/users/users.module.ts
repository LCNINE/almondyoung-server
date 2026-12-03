import { Module } from '@nestjs/common';
import { UsersController } from './users.controller';
import { UsersService } from './users.service';
import { UsersBatchReader } from './users-batch.reader';

@Module({
  controllers: [UsersController],
  providers: [UsersService, UsersBatchReader],
  exports: [UsersService],
})
export class AdminUserModule {}
