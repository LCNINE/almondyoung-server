/** @jest-environment jsdom */
import {
  clearCsIntakeDraft,
  loadCsIntakeDraft,
  saveCsIntakeDraft,
  type CsIntakeDraft,
} from './cs-intake-recovery';
import { markCsDraftSignedOut } from './cs-draft-owner';

const draft: CsIntakeDraft = {
  userId: 'user-a',
  orderId: 'order-a',
  intakeId: '11111111-1111-4111-8111-111111111111',
  subject: '배송 확인',
  description: '확인 중',
  initialStatus: 'open',
  priority: 'high',
  createdAt: 123,
  outcomeUnknown: false,
};

beforeEach(() => window.sessionStorage.clear());

it('새로고침 뒤 같은 담당자·주문의 접수 ID와 본문을 보존한다', () => {
  saveCsIntakeDraft(draft);

  expect(loadCsIntakeDraft('user-a', 'order-a')).toEqual(draft);
  expect(loadCsIntakeDraft('user-a', 'order-b')).toBeNull();
  expect(loadCsIntakeDraft('user-a', 'order-a')).toEqual(draft);

  clearCsIntakeDraft('user-a', 'order-a');
  expect(loadCsIntakeDraft('user-a', 'order-a')).toBeNull();
});

it('새 문의 사유를 보존하고 옛 초안의 빠진 사유도 읽는다', () => {
  saveCsIntakeDraft({ ...draft, contactReason: 'order_change' });
  expect(loadCsIntakeDraft('user-a', 'order-a')?.contactReason).toBe(
    'order_change'
  );

  saveCsIntakeDraft(draft);
  expect(loadCsIntakeDraft('user-a', 'order-a')).toEqual(draft);

  window.sessionStorage.setItem(
    'cs-intake:user-a:order-a',
    JSON.stringify({ ...draft, contactReason: 'unknown_reason' })
  );
  expect(loadCsIntakeDraft('user-a', 'order-a')).toMatchObject({
    intakeId: draft.intakeId,
    subject: draft.subject,
    description: draft.description,
    contactReason: 'unknown_reason',
  });
});

it('담당자가 바뀌면 앞사람의 접수 본문을 폐기한다', () => {
  saveCsIntakeDraft(draft);

  expect(loadCsIntakeDraft('user-b', 'order-a')).toBeNull();
  expect(loadCsIntakeDraft('user-a', 'order-a')).toBeNull();
  expect(window.sessionStorage.length).toBe(1);
});

it('담당자가 바뀌면 접수와 연락 초안을 함께 폐기한다', () => {
  saveCsIntakeDraft(draft);
  window.sessionStorage.setItem('cs-contact:user-a:order-a', '통화 초안');

  expect(loadCsIntakeDraft('user-b', 'order-a')).toBeNull();
  expect(window.sessionStorage.getItem('cs-contact:user-a:order-a')).toBeNull();
});

it('연락 초안만 있던 담당자에서 바뀌어도 앞사람의 연락 글을 폐기한다', () => {
  window.sessionStorage.setItem('cs-intake-owner', 'user-a');
  window.sessionStorage.setItem('cs-contact:user-a:order-a', '통화 초안');

  expect(loadCsIntakeDraft('user-b', 'order-a')).toBeNull();
  expect(window.sessionStorage.getItem('cs-contact:user-a:order-a')).toBeNull();
});

it('로그아웃 뒤 앞 담당자의 늦은 저장이 초안을 되살리지 못한다', () => {
  saveCsIntakeDraft(draft);
  window.sessionStorage.setItem('cs-contact:user-a:order-a', '통화 초안');

  markCsDraftSignedOut('user-a');

  expect(window.sessionStorage.getItem('cs-contact:user-a:order-a')).toBeNull();
  expect(saveCsIntakeDraft(draft)).toBe(false);
  expect(loadCsIntakeDraft('user-b', 'order-a')).toBeNull();
});

it('앞 담당자의 늦은 응답은 새 담당자의 저장 값을 지우거나 되살리지 못한다', () => {
  saveCsIntakeDraft(draft);
  expect(loadCsIntakeDraft('user-b', 'order-a')).toBeNull();
  const next = { ...draft, userId: 'user-b', subject: '새 담당자 문의' };
  expect(saveCsIntakeDraft(next)).toBe(true);

  expect(saveCsIntakeDraft(draft)).toBe(false);
  clearCsIntakeDraft('user-a', 'order-a');
  expect(loadCsIntakeDraft('user-b', 'order-a')).toEqual(next);
});

it('깨진 저장 값과 저장소 접근 실패로 화면이 죽지 않는다', () => {
  window.sessionStorage.setItem('cs-intake:user-a:order-a', '{');
  expect(loadCsIntakeDraft('user-a', 'order-a')).toBeNull();

  const spy = jest
    .spyOn(Storage.prototype, 'getItem')
    .mockImplementation(() => {
      throw new Error('blocked');
    });
  expect(loadCsIntakeDraft('user-a', 'order-a')).toBeNull();
  spy.mockRestore();
});
