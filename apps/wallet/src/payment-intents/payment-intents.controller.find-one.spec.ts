import { NotFoundException } from '@nestjs/common';

// Mock wallet.module to prevent EventsModule.forApp requiring KAFKA_BROKERS in test environment
jest.mock('../wallet.module', () => ({
  AuthenticatedRequest: jest.fn(),
}));

import { PaymentIntentsController } from './payment-intents.controller';
import type { PaymentIntentsService } from './payment-intents.service';
import type { RefundsService } from '../refunds/refunds.service';
import type { TossApiClient } from '../providers/toss/toss-api.client';
import type { AuthenticatedRequest } from '../wallet.module';

describe('PaymentIntentsController 결제 건 조회', () => {
  function setup(ownerUserId: string | null) {
    const service = {
      findByIdOrThrow: jest.fn().mockResolvedValue({ id: 'intent-1', userId: ownerUserId, clientSecret: 'secret' }),
    };
    const controller = new PaymentIntentsController(
      service as unknown as PaymentIntentsService,
      {} as RefundsService,
      {} as TossApiClient,
    );

    return controller;
  }

  it('고객은 자기 결제 건을 본다', async () => {
    const request = { jwtUserId: 'user-1' } as AuthenticatedRequest;

    await expect(setup('user-1').findOne('intent-1', request)).resolves.toMatchObject({ id: 'intent-1' });
  });

  it('고객은 남의 결제 건을 없는 것으로 본다', async () => {
    const request = { jwtUserId: 'user-1' } as AuthenticatedRequest;

    await expect(setup('user-2').findOne('intent-1', request)).rejects.toBeInstanceOf(NotFoundException);
  });

  it('아직 주인이 없는 결제 건은 결제창 첫 진입에서 보인다', async () => {
    const request = { jwtUserId: 'user-1' } as AuthenticatedRequest;

    await expect(setup(null).findOne('intent-1', request)).resolves.toMatchObject({ id: 'intent-1' });
  });

  it('머천트 키 호출은 주인과 상관없이 본다', async () => {
    const request = { isApiKeyAuth: true } as AuthenticatedRequest;

    await expect(setup('user-2').findOne('intent-1', request)).resolves.toMatchObject({ id: 'intent-1' });
  });
});
