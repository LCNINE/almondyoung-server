import { assertOutsideRepo, toMembersCsv } from './member-export-rules';

describe('assertOutsideRepo', () => {
  it('레포 안의 경로는 거절한다', () => {
    expect(() => assertOutsideRepo('/repo/tmp/members.csv', '/repo')).toThrow('레포 안');
    expect(() => assertOutsideRepo('/repo/members.csv', '/repo')).toThrow('레포 안');
    expect(() => assertOutsideRepo('/repo', '/repo')).toThrow('레포 안');
  });

  it('돌아 들어오는 경로도 레포 안으로 본다', () => {
    expect(() => assertOutsideRepo('/vault/../repo/tmp/members.csv', '/repo')).toThrow('레포 안');
    expect(() => assertOutsideRepo('/repo/tmp/members.csv', '/repo/')).toThrow('레포 안');
  });

  it('레포 밖이면 통과한다 — 이름만 비슷한 옆 폴더, 레포를 거쳐 나가는 경로도', () => {
    expect(() => assertOutsideRepo('/repo-vault/members.csv', '/repo')).not.toThrow();
    expect(() => assertOutsideRepo('/repo/../vault/members.csv', '/repo')).not.toThrow();
    expect(() => assertOutsideRepo('/vault/members.csv', '/repo')).not.toThrow();
  });
});

describe('toMembersCsv', () => {
  it('머리글 한 줄과 회원마다 한 줄을 낸다', () => {
    expect(toMembersCsv([{ userId: 'u-1', name: '가,나', phone: '+821000000001' }])).toBe(
      'user_id,name,phone\nu-1,"가,나",+821000000001\n',
    );
    expect(
      toMembersCsv([
        { userId: 'u-1', name: '가', phone: '01000000001' },
        { userId: 'u-2', name: '나', phone: '010-0000-0002' },
      ]),
    ).toBe('user_id,name,phone\nu-1,가,01000000001\nu-2,나,010-0000-0002\n');
  });

  it('쉼표·따옴표·줄바꿈이 든 칸은 큰따옴표로 감싸고 따옴표는 둘로 적는다', () => {
    expect(toMembersCsv([{ userId: 'u-1', name: '가"나"', phone: '01000000001' }])).toBe(
      'user_id,name,phone\nu-1,"가""나""",01000000001\n',
    );
    expect(toMembersCsv([{ userId: 'u-1', name: '가\n나', phone: '01000000001\r' }])).toBe(
      'user_id,name,phone\nu-1,"가\n나","01000000001\r"\n',
    );
  });

  it('회원이 없으면 머리글만 낸다', () => {
    expect(toMembersCsv([])).toBe('user_id,name,phone\n');
  });
});
