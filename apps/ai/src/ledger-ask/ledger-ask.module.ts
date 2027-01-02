import { Module } from '@nestjs/common';
import { LedgerAskController } from './controllers/ledger-ask.controller';
import { AnalyticsLedgerClient } from './services/analytics-ledger.client';
import { LedgerAskService } from './services/ledger-ask.service';
import { ledgerModelProvider } from './services/ledger-model';

@Module({
  controllers: [LedgerAskController],
  providers: [LedgerAskService, AnalyticsLedgerClient, ledgerModelProvider],
})
export class LedgerAskModule {}
