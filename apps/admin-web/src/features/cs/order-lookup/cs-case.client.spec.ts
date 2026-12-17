import { getCsCaseBrief } from './cs-case.client';

const mockGet = jest.fn();
jest.mock('@/lib/api/client', () => ({
  client: { get: (...args: unknown[]) => mockGet(...args) },
}));

it('요청한 CS 건 ID와 응답 ID가 다르면 보여 주지 않는다', async () => {
  mockGet.mockResolvedValue({
    data: {
      id: 'other-case',
      status: 'open',
      subject: '다른 건',
      description: null,
      priority: 'high',
    },
  });

  await expect(getCsCaseBrief('expected-case')).rejects.toThrow(
    'CS 기록을 읽지 못했습니다.'
  );
  expect(mockGet).toHaveBeenCalledWith(
    expect.stringContaining('/cs-cases/expected-case')
  );
});

it('화면에 쓰는 필드만 남긴다', async () => {
  mockGet.mockResolvedValue({
    data: {
      id: 'case-1',
      status: 'closed',
      subject: '확인',
      description: null,
      priority: 'high',
      metadata: { private: '사용하지 않음' },
      timeline: [{ body: '사용하지 않음' }],
    },
  });

  await expect(getCsCaseBrief('case-1')).resolves.toEqual({
    id: 'case-1',
    status: 'closed',
    subject: '확인',
    description: null,
    priority: 'high',
  });
});
