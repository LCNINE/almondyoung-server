import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { LedgerAskDto } from './ledger-ask.dto';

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

  it('retryOf 는 uuid 만 받는다', async () => {
    const retryOf = '7b1c2d3e-0000-4000-8000-000000000001';
    await expect(validate({ question: '올해 매출 합계', retryOf })).resolves.toEqual({
      question: '올해 매출 합계',
      retryOf,
    });
    await expect(validate({ question: '올해 매출 합계', retryOf: 'q-1' })).rejects.toBeInstanceOf(BadRequestException);
  });
});
