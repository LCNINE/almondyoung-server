import { runningCycleOf, startedByOf, userStarterOf } from './cycle-starter';

describe('수집 시작자 표시 경계', () => {
  it('정상 표시 이름은 유지하고 내부 ID는 응답에서 제외한다', () => {
    const starter = userStarterOf({ userId: 'worker-1', name: '김담당', email: 'worker@example.invalid' });

    expect(starter).toEqual({ kind: 'user', userId: 'worker-1', name: '김담당' });
    expect(startedByOf(starter)).toEqual({ kind: 'user', name: '김담당' });
  });

  it('이름 없는 토큰의 이메일·로그인 ID를 반환하거나 저장하지 않는다', () => {
    const starter = userStarterOf({ userId: 'worker-1', login_id: 'login-1', email: 'worker@example.invalid' });

    expect(starter).toEqual({ kind: 'user', userId: 'worker-1', name: null });
    expect(startedByOf(starter)).toEqual({ kind: 'user' });
  });

  it('옛 실행 기록의 이메일도 already_running 응답에서 제외한다', () => {
    expect(
      runningCycleOf({
        status: 'in_progress',
        runStartedAt: new Date('2026-12-02T05:30:00.000Z'),
        runStartedByKind: 'user',
        runStartedByName: 'worker@example.invalid',
      }),
    ).toEqual({ runningSince: new Date('2026-12-02T05:30:00.000Z'), startedBy: { kind: 'user' } });
  });

  it.each(['staff1', '김담당'])('저장된 이름 %s 는 출처를 증명할 수 없어 응답에서 제외한다', (storedName) => {
    expect(
      runningCycleOf({
        status: 'in_progress',
        runStartedAt: new Date('2026-12-02T05:30:00.000Z'),
        runStartedByKind: 'user',
        runStartedByName: storedName,
      }),
    ).toEqual({ runningSince: new Date('2026-12-02T05:30:00.000Z'), startedBy: { kind: 'user' } });
  });
});
