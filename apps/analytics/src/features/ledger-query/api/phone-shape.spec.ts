import { BadRequestException, ValidationPipe } from '@nestjs/common';
import { LedgerRecordBodyDto } from './ledger-query.dto';
import { hasPhoneShape, PHONE_REFUSAL } from './phone-shape';

/** 걸려야 하는 모양. 쌍둥이 스펙(apps/ai/src/ledger-ask/dto/phone-shape.spec.ts)과 같은 목록이다. */
const PHONES = [
  '010-1234-5678 고객이 얼마 샀어?',
  '01012345678',
  '011 123 4567',
  '010.1234.5678 주문',
  '02-123-4567',
  '031-123-4567 매장',
  '070-1234-5678',
  '0507-1234-5678 안심번호',
  '+82 10-1234-5678',
  '+82-2-123-4567',
  '+821012345678',
];

/** 걸리면 안 되는 금액·건수·날짜. */
const NOT_PHONES = [
  '1000000원 이상 쓴 고객',
  '100만원 이상 쓴 고객 수',
  '2026-12-21 이후 주문',
  '최근 3개월',
  '90일 동안 안 산 고객',
  '010',
  '2026-01 매출',
  '2025-01-01부터 2025-12-31까지',
  '상위 300명',
];

describe('hasPhoneShape', () => {
  it.each(PHONES)('전화번호 모양이다: %s', (text) => {
    expect(hasPhoneShape(text)).toBe(true);
  });

  it.each(NOT_PHONES)('전화번호 모양이 아니다: %s', (text) => {
    expect(hasPhoneShape(text)).toBe(false);
  });
});

describe('LedgerRecordBodyDto.question', () => {
  /** apps/analytics/src/main.ts 의 전역 ValidationPipe 와 같은 설정. 거절되면 컨트롤러에 닿지 않아 아무것도 적히지 않는다. */
  const pipe = new ValidationPipe({
    whitelist: true,
    transform: true,
    forbidNonWhitelisted: false,
    disableErrorMessages: false,
    validationError: { target: false, value: false },
  });
  const validate = (body: unknown) => pipe.transform(body, { type: 'body', metatype: LedgerRecordBodyDto });

  it('전화번호 모양이 든 질문은 400 이고 이유를 말한다', async () => {
    const failure = await validate({ question: '010-1234-5678 고객이 얼마 샀어?' }).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(BadRequestException);
    expect(failure).toMatchObject({ response: { message: [PHONE_REFUSAL] } });
  });

  it('금액·날짜가 든 질문은 받는다', async () => {
    await expect(validate({ question: '2026-01 이후 100만원 이상 쓴 고객 수' })).resolves.toBeInstanceOf(LedgerRecordBodyDto);
  });
});
