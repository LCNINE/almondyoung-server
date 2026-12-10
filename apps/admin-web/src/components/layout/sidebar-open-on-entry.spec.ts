import { sidebarOpenOnEntry } from './sidebar-open-on-entry';

describe('sidebarOpenOnEntry', () => {
  it('정체 보드는 사이드바를 접고 들어온다', () => {
    expect(sidebarOpenOnEntry('/order/stall-board')).toBe(false);
  });

  it('다른 화면은 사이드바를 연다', () => {
    expect(sidebarOpenOnEntry('/order/history')).toBe(true);
  });
});
