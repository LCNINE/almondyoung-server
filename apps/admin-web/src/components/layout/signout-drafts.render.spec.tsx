/** @jest-environment jsdom */
import type { ReactNode } from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import WrongAccountPage from '@/app/wrong-account/page';
import { loadContactDraft } from '@/features/cs/order-lookup/contact-draft-recovery';
import {
  saveCsIntakeDraft,
  type CsIntakeDraft,
} from '@/features/cs/order-lookup/cs-intake-recovery';
import { Header } from './header';
import { TenantShell } from './tenant-shell/tenant-shell';

type Handlers = {
  onSuccess: (data?: { redirectUrl?: string }) => void;
  onError: (error: Error) => void;
};
let respond: (handlers: Handlers) => void;
const signout = jest.fn(async (_: undefined, handlers: Handlers) =>
  respond(handlers)
);

jest.mock('@/lib/services/auth', () => ({
  useSignout: () => ({ mutateAsync: signout, isPending: false }),
}));
jest.mock('@/lib/services/auth/tenant-signout', () => ({
  useTenantShellSignout: () => ({ mutateAsync: signout, isPending: false }),
}));
jest.mock('@/lib/services/users', () => ({
  useMe: () => ({ data: { username: '담당자' }, isLoading: false }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissions: () => ({ status: 'ready', roles: [], permissions: [] }),
}));
jest.mock('@/lib/auth/screen-access', () => ({
  canAccess: () => false,
  resolveScreenAccess: () => null,
}));
jest.mock('next/navigation', () => ({ usePathname: () => '/' }));
jest.mock('next/dynamic', () => ({
  __esModule: true,
  default: () => () => null,
}));
jest.mock('@/features/assistant/components/assistant-button', () => ({
  AssistantButton: () => null,
}));
jest.mock('./mobile-nav', () => ({ MobileNav: () => null }));
jest.mock('./top-menu', () => ({ TopMenu: () => null }));
jest.mock('sonner', () => ({ toast: { error: jest.fn() } }));
jest.mock('@/components/ui/dropdown-menu', () => {
  const Box = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
  return {
    DropdownMenu: Box,
    DropdownMenuTrigger: Box,
    DropdownMenuContent: Box,
    DropdownMenuSeparator: () => null,
    DropdownMenuItem: ({
      children,
      onClick,
    }: {
      children?: ReactNode;
      onClick?: () => void;
    }) => (
      <button type="button" onClick={onClick}>
        {children}
      </button>
    ),
  };
});

const intake: CsIntakeDraft = {
  userId: 'user-a',
  orderId: 'order-a',
  intakeId: '11111111-1111-4111-8111-111111111111',
  subject: '배송 확인',
  description: '확인 중',
  initialStatus: 'open',
  priority: 'normal',
  createdAt: 123,
  outcomeUnknown: false,
};

const shells = {
  '기본 머리글': <Header activeMenu="" address="/" onMenuChange={jest.fn()} />,
  '테넌트 셸': (
    <TenantShell displayName="acme" logoUrl={null}>
      본문
    </TenantShell>
  ),
};

function draftKeys(): string[] {
  return Object.keys(window.sessionStorage).filter((key) =>
    /^cs-(intake|contact):/.test(key)
  );
}

beforeEach(() => {
  signout.mockClear();
  window.location.hash = '';
  window.sessionStorage.clear();
  window.sessionStorage.setItem('cs-intake-owner', 'user-a');
  window.sessionStorage.setItem(
    'cs-intake:user-a:order-a',
    JSON.stringify(intake)
  );
  window.sessionStorage.setItem('cs-contact:user-a:order-a', '통화 초안');
  window.sessionStorage.setItem('other', '그대로');
});

// 로그아웃에 성공한 페이지는 저장을 계속 막으므로 실패 쪽을 먼저 본다.
describe.each(Object.entries(shells))('%s 로그아웃 실패', (_, shell) => {
  it('적던 글을 남긴다', async () => {
    respond = ({ onError }) => onError(new Error('failed'));
    render(shell);
    fireEvent.click(screen.getByRole('button', { name: /로그아웃/ }));

    await waitFor(() => expect(signout).toHaveBeenCalledTimes(1));
    expect(draftKeys()).toHaveLength(2);
    expect(window.location.hash).toBe('');
  });
});

describe.each(Object.entries(shells))('%s 로그아웃 성공', (_, shell) => {
  it('주소를 옮기기 전에 적던 글을 지우고 되살리지 않는다', async () => {
    respond = ({ onSuccess }) => onSuccess({ redirectUrl: '#signed-out' });
    render(shell);
    fireEvent.click(screen.getByRole('button', { name: /로그아웃/ }));

    await waitFor(() => expect(window.location.hash).toBe('#signed-out'));
    expect(draftKeys()).toEqual([]);
    expect(window.sessionStorage.getItem('other')).toBe('그대로');

    loadContactDraft('user-a', 'order-a');
    expect(saveCsIntakeDraft(intake)).toBe(false);
    expect(draftKeys()).toEqual([]);
  });
});

it('쓸 수 없는 계정 화면의 로그아웃도 적던 글을 지운다', () => {
  render(<WrongAccountPage />);
  const link = screen.getByRole('link', { name: '로그아웃' });
  link.addEventListener('click', (event) => event.preventDefault());
  fireEvent.click(link);

  expect(draftKeys()).toEqual([]);
});
