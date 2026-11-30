/** @jest-environment jsdom */
import * as React from 'react';
import { render, screen } from '@testing-library/react';
import { type MenuItem } from '@/lib/utils/menu';
import { SidebarProvider, SidebarMenu } from '@/components/ui/sidebar';
import { SidebarMenuItemRecursive } from './sidebar-menu-item';

jest.mock('./menu-item-badges', () => ({
  MenuItemBadges: () => null,
}));

jest.mock('@/lib/utils/icons', () => ({
  IconComponent: () => null,
}));

jest.mock('next/link', () => ({
  __esModule: true,
  default: ({
    href,
    children,
    ...rest
  }: {
    href: string;
    children: React.ReactNode;
  }) => (
    <a href={href} {...rest}>
      {children}
    </a>
  ),
}));

beforeAll(() => {
  window.matchMedia = jest.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    addEventListener: jest.fn(),
    removeEventListener: jest.fn(),
  }));
});

const group: MenuItem = {
  id: 'step-3',
  title: '출고 단계',
  step: 3,
  children: [
    {
      id: 'track',
      title: '발송 확인',
      no: '4-4',
      must: true,
      path: '/order/stall-board?stage=track',
    },
  ],
};

function renderItem(item: MenuItem, collapsedItems: string[] = []) {
  return render(
    <SidebarProvider>
      <SidebarMenu>
        <SidebarMenuItemRecursive
          item={item}
          collapsedItems={collapsedItems}
          onToggleExpanded={jest.fn()}
          onItemClick={jest.fn()}
        />
      </SidebarMenu>
    </SidebarProvider>
  );
}

describe('SidebarMenuItemRecursive', () => {
  it('step 이 있는 묶음은 STEP 배지와 제목을 그린다', () => {
    renderItem(group);

    expect(screen.getByText('STEP 3')).toBeTruthy();
    expect(screen.getByText('출고 단계')).toBeTruthy();
  });

  it('번호와 필수가 있는 항목은 링크로 나온다', () => {
    renderItem(group);

    const link = screen.getByRole('link', { name: /4-4\..*발송 확인.*필수/ });

    expect(link.getAttribute('href')).toBe('/order/stall-board?stage=track');
  });

  it('step 이 없는 묶음은 STEP 을 그리지 않는다', () => {
    renderItem({ ...group, id: 'plain', step: undefined });

    expect(screen.queryByText(/STEP/)).toBeNull();
  });

  it('아무것도 접지 않으면 하위 링크가 바로 보인다', () => {
    renderItem(group);

    expect(screen.getByRole('link')).toBeTruthy();
  });

  it('접힌 묶음의 하위 링크는 그리지 않는다', () => {
    renderItem(group, ['step-3']);

    expect(screen.queryByRole('link')).toBeNull();
  });
});
