import { actorNameOf } from './manual-order-actor';

describe('actorNameOf', () => {
  it('실명이 없으면 아이디, 그다음 이메일로 물러서고 셋 다 없으면 null', () => {
    expect(actorNameOf({ name: '김담당', login_id: 'kim' })).toBe('김담당');
    expect(actorNameOf({ name: ' ', login_id: 'kim', email: 'k@example.com' })).toBe('kim');
    expect(actorNameOf({ email: 'k@example.com' })).toBe('k@example.com');
    expect(actorNameOf({ userId: 'u1' })).toBeNull();
    expect(actorNameOf(undefined)).toBeNull();
  });
});
