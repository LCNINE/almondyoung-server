/**
 * @jest-environment jsdom
 */
import { createPendingRequest } from './pending-request';

const store = () =>
  createPendingRequest<string>({ windowName: '', textOf: () => '' });
const lost = () => Promise.reject(new Error('끊김'));
const warns = () =>
  !window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

it('한쪽이 끝나도 결과를 모르는 다른 쪽의 새로고침 경고는 남는다', async () => {
  const io = store();
  const move = store();
  await expect(io.send('입고', lost)).rejects.toThrow();
  expect(warns()).toBe(true);

  await move.send('이동', async () => {});
  expect(warns()).toBe(true);

  await io.send('입고', async () => {});
  expect(warns()).toBe(false);
});
