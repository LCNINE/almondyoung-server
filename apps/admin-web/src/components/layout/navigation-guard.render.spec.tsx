/** @jest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { registerNavigationGuard } from '@/lib/navigation-guard';
import { HeaderSearch } from './header-search';
import { MobileNav } from './mobile-nav';

const mockPush = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock('@/hooks/use-permission', () => ({
  usePermissions: () => ({ status: 'ready', permissions: [] }),
}));
jest.mock('@/lib/auth/screen-access', () => ({
  isMenuItemVisible: () => true,
  filterMenuItems: (items: object[]) => items,
}));
jest.mock('@/lib/utils/menu', () => ({
  mainMenus: [
    {
      id: 'goods',
      title: '상품',
      icon: 'Package',
      children: [{ id: 'list', title: '상품 목록', path: '/goods' }],
    },
  ],
  menuLabel: (item: { title: string }) => item.title,
}));
jest.mock('./menu-item-badges', () => ({ MenuItemBadges: () => null }));
jest.mock('./menu-item-title', () => ({
  MenuItemTitle: ({ item }: { item: { title: string } }) => (
    <span>{item.title}</span>
  ),
}));

const onMenuChange = jest.fn();
let approve: (() => void) | null = null;
let unregister: () => void = () => undefined;

beforeAll(() => {
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
});

beforeEach(() => {
  jest.clearAllMocks();
  approve = null;
  unregister = registerNavigationGuard((go) => {
    approve = go;
  });
});

afterEach(() => {
  unregister();
  cleanup();
});

function pickFromSearch() {
  render(<HeaderSearch />);
  fireEvent.change(screen.getByPlaceholderText('메뉴 검색'), {
    target: { value: '목록' },
  });
  fireEvent.click(screen.getByRole('option'));
}

function pickFromMobileMenu() {
  render(
    <MobileNav activeMenu="goods" address="" onMenuChange={onMenuChange} />
  );
  fireEvent.click(screen.getByLabelText('메뉴 열기'));
  fireEvent.click(screen.getByText('상품 목록'));
}

it.each([
  ['메뉴 검색', pickFromSearch],
  ['모바일 메뉴', pickFromMobileMenu],
])('%s 은 떠나도 되는지 확인한 뒤에 옮겨 간다', (_, pick) => {
  pick();

  expect(mockPush).not.toHaveBeenCalled();
  expect(onMenuChange).not.toHaveBeenCalled();

  approve?.();

  expect(mockPush).toHaveBeenCalledWith('/goods');
});
