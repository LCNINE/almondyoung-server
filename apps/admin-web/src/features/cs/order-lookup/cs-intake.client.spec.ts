import { createCsIntake, type CreateCsIntakeInput } from './cs-intake.client';

const mockPost = jest.fn();
jest.mock('@/lib/api/client', () => ({
  client: { post: (...args: unknown[]) => mockPost(...args) },
}));

const input: CreateCsIntakeInput = {
  intakeId: '11111111-1111-4111-8111-111111111111',
  salesOrderId: '22222222-2222-4222-8222-222222222222',
  subject: '문의',
  description: '',
  initialStatus: 'open',
  priority: 'normal',
};

beforeEach(() => mockPost.mockReset());

it('접수 ID를 포함한 본문을 전송하고 확인된 결과만 돌려준다', async () => {
  const result = {
    intakeId: input.intakeId,
    caseId: input.intakeId,
    linkId: 'link-1',
    result: 'already_saved',
  };
  mockPost.mockResolvedValue({ data: { ...result, ignored: 'private' } });

  await expect(createCsIntake(input)).resolves.toEqual(result);
  expect(mockPost).toHaveBeenCalledWith(
    expect.stringContaining('/cs-intakes'),
    input
  );
});

it('응답의 사례 ID가 요청과 다르면 저장 성공으로 단정하지 않는다', async () => {
  mockPost.mockResolvedValue({
    data: {
      intakeId: input.intakeId,
      caseId: 'other',
      linkId: 'link-1',
      result: 'created',
    },
  });

  await expect(createCsIntake(input)).rejects.toThrow(
    '저장 여부를 확인할 수 없습니다.'
  );
});
