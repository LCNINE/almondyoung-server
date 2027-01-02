import { Test } from '@nestjs/testing';
import { LedgerAskController } from './controllers/ledger-ask.controller';
import { LedgerAskModule } from './ledger-ask.module';
import { LedgerAskService } from './services/ledger-ask.service';

describe('LedgerAskModule', () => {
  it('키 없이도 엮인다 — Anthropic 클라이언트는 부를 때 꺼낸다', async () => {
    const saved = process.env.ANTHROPIC_API_KEY;
    delete process.env.ANTHROPIC_API_KEY;
    try {
      const moduleRef = await Test.createTestingModule({ imports: [LedgerAskModule] }).compile();
      expect(moduleRef.get(LedgerAskController)).toBeInstanceOf(LedgerAskController);
      expect(moduleRef.get(LedgerAskService)).toBeInstanceOf(LedgerAskService);
    } finally {
      if (saved !== undefined) process.env.ANTHROPIC_API_KEY = saved;
    }
  });
});
