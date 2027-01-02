import { of } from 'rxjs';
import { MembershipServiceClient } from './membership-service.client';

describe('MembershipServiceClient.getCurrentHolderUserIds', () => {
  const makeClient = (data: unknown) =>
    new MembershipServiceClient(
      { post: jest.fn(() => of({ data })) } as never,
      {
        get: jest.fn((key: string) => (key === 'MEMBERSHIP_SERVICE_URL' ? 'http://membership.local' : undefined)),
      } as never,
      { headers: () => ({}) } as never,
    );

  it('이용권을 가진 회원번호를 돌려준다', async () => {
    await expect(makeClient({ userIds: ['u1'] }).getCurrentHolderUserIds()).resolves.toEqual(['u1']);
  });

  // 빈 목록은 «전원 끝났다» 로 읽혀 회원을 그룹에서 빼게 한다. 모양이 다른 응답을 빈 목록으로 바꾸면 안 된다.
  it.each([undefined, {}, { userIds: null }])('응답에 목록이 없으면(%j) 던진다', async (data) => {
    await expect(makeClient(data).getCurrentHolderUserIds()).rejects.toThrow();
  });
});
