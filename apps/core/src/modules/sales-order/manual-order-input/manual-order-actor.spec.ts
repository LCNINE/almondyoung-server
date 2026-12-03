import { actorNameOf } from './manual-order-actor';

describe('actorNameOf', () => {
  it('표시 이름만 남기고 아이디·이메일·내부 ID 는 익명으로 둔다', () => {
    expect(actorNameOf({ name: '김담당', login_id: 'kim' })).toBe('김담당');
    expect(actorNameOf({ name: ' ', login_id: 'kim', email: 'worker@example.invalid' })).toBeNull();
    expect(actorNameOf({ email: 'worker@example.invalid' })).toBeNull();
    expect(actorNameOf({ name: 'worker@example.invalid' })).toBeNull();
    expect(actorNameOf({ name: '55555555-5555-4555-8555-555555555555' })).toBeNull();
    expect(actorNameOf({ userId: 'u1' })).toBeNull();
    expect(actorNameOf(undefined)).toBeNull();
  });
});
