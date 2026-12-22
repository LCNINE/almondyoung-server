import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { LedgerAskDto } from './ledger-ask.dto';
import { PHONE_REFUSAL } from './phone-shape';

/**
 * main.ts 의 전역 ValidationPipe 와 같은 설정. 이 파이프에서 거절되면 요청은 컨트롤러에 닿지 않으므로
 * 서비스도 Anthropic 도 불리지 않는다.
 */
const pipe = new ValidationPipe({
  whitelist: true,
  transform: true,
  forbidNonWhitelisted: false,
  disableErrorMessages: false,
  validationError: { target: false, value: false },
});

function validate(body: unknown): Promise<LedgerAskDto> {
  return pipe.transform(body, { type: 'body', metatype: LedgerAskDto });
}

describe('LedgerAskDto', () => {
  it('질문은 앞뒤 공백을 지운다', async () => {
    await expect(validate({ question: '  올해 매출 합계  ' })).resolves.toEqual({ question: '올해 매출 합계' });
  });

  it('빈 질문·공백뿐인 질문은 400 이다', async () => {
    await expect(validate({ question: '' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate({ question: '   ' })).rejects.toBeInstanceOf(BadRequestException);
    await expect(validate({})).rejects.toBeInstanceOf(BadRequestException);
  });

  it('500자는 받고 501자는 400 이다', async () => {
    await expect(validate({ question: '가'.repeat(500) })).resolves.toBeInstanceOf(LedgerAskDto);
    await expect(validate({ question: '가'.repeat(501) })).rejects.toBeInstanceOf(BadRequestException);
  });

  it('전화번호 모양이 든 질문은 400 이고 이유를 말한다 — 컨트롤러에 닿지 않으므로 Claude 도 불리지 않는다', async () => {
    for (const question of ['010-1234-5678 고객이 얼마 샀어?', '01012345678 주문 내역', '02-123-4567 매장', '+82 10-1234-5678']) {
      const failure = await validate({ question }).catch((e: unknown) => e);
      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure).toMatchObject({ response: { message: [PHONE_REFUSAL] } });
    }
  });

  it('금액·날짜·기간이 든 질문은 받는다', async () => {
    await expect(validate({ question: '2026-01 이후 3개월 동안 100만원 이상 쓴 고객 수' })).resolves.toBeInstanceOf(LedgerAskDto);
  });

  it('retryOf 는 uuid 만 받는다', async () => {
    const retryOf = '7b1c2d3e-0000-4000-8000-000000000001';
    await expect(validate({ question: '올해 매출 합계', retryOf })).resolves.toEqual({
      question: '올해 매출 합계',
      retryOf,
    });
    await expect(validate({ question: '올해 매출 합계', retryOf: 'q-1' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
