import { validateSync } from 'class-validator';
import { CreateCsIntakeDto } from './create-cs-intake.dto';

const base = {
  intakeId: '11111111-1111-4111-8111-111111111111',
  salesOrderId: '22222222-2222-4222-8222-222222222222',
  initialStatus: 'open' as const,
  subject: '합성 상담',
};

it('옛 화면의 사유 없는 접수는 첫 배포에서 허용한다', () => {
  expect(validateSync(Object.assign(new CreateCsIntakeDto(), base))).toHaveLength(0);
});

it('정해진 문의 사유만 받는다', () => {
  expect(validateSync(Object.assign(new CreateCsIntakeDto(), base, { contactReason: 'order_change' }))).toHaveLength(0);
  expect(
    validateSync(Object.assign(new CreateCsIntakeDto(), base, { contactReason: 'unknown_reason' })).some(
      (error) => error.property === 'contactReason',
    ),
  ).toBe(true);
});
