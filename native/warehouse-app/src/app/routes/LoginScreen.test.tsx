import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import {
  createMemoryPrefs,
  type DevicePrefs,
} from '../../core/data/devicePrefs';
import { ScanProvider } from '../../core/hardware/scan/ScanProvider';
import { SessionProvider } from '../session-context';
import { WarehouseProvider } from '../warehouse-context';
import { readLastWorker } from '../lastWorker';
import { LoginScreen } from './LoginScreen';
import type { Session } from '../../core/auth/session';

vi.mock('@tauri-apps/api/app', () => ({ getVersion: async () => '0.1.242' }));

function stubSession(over: Partial<Session> = {}): Session {
  return {
    bootstrap: async () => {},
    isAuthenticated: () => false,
    getAccessToken: async () => 'tok',
    login: async () => {},
    logout: async () => {},
    subscribe: () => () => {},
    ...over,
  } satisfies Session;
}

const NOW = () => new Date('2026-12-16T09:00:00+09:00');
const YESTERDAY = Date.parse('2026-12-15T18:02:00+09:00');

function seeded(): DevicePrefs {
  return createMemoryPrefs({
    'almondwms.lastWorker': JSON.stringify({ name: '정중식', at: YESTERDAY }),
    'almondwms.warehouse': JSON.stringify({ id: 'w1', name: '부천 물류창고' }),
  });
}

function renderLogin({
  session = stubSession(),
  prefs = seeded(),
  station = true,
}: { session?: Session; prefs?: DevicePrefs; station?: boolean } = {}) {
  render(
    <SessionProvider session={session}>
      <ScanProvider>
        <WarehouseProvider prefs={prefs}>
          <LoginScreen station={station} prefs={prefs} now={NOW} />
        </WarehouseProvider>
      </ScanProvider>
    </SessionProvider>
  );

  return prefs;
}

describe('LoginScreen', () => {
  it('지난번 작업자를 반기고 창고와 마지막으로 쓴 때를 보인다', () => {
    renderLogin();

    expect(
      screen.getByRole('heading', { name: /정중식 님,\s*이어서 할까요/ })
    ).toBeInTheDocument();
    expect(
      screen.getByText('부천 물류창고 · 어제 18:02까지 썼어요')
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '다른 사람으로 로그인' })
    ).toBeInTheDocument();
  });

  it('지난번 작업자가 없으면 로그인 버튼 하나', () => {
    renderLogin({ prefs: createMemoryPrefs() });

    expect(
      screen.getByRole('heading', { name: /로그인하고\s*시작할까요/ })
    ).toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: '다른 사람으로 로그인' })
    ).not.toBeInTheDocument();
  });

  it('로그인을 누르면 session.login 을 부르고, 누르는 동안 버튼이 꺼진다', async () => {
    let finish = () => {};
    const login = vi.fn(
      () => new Promise<void>((resolve) => (finish = resolve))
    );
    renderLogin({ session: stubSession({ login }) });

    await userEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(login).toHaveBeenCalledWith(undefined, undefined);
    expect(
      screen.getByRole('button', { name: '브라우저에서 로그인하는 중…' })
    ).toBeDisabled();
    finish();
  });

  it('다른 사람으로 로그인은 지난번 작업자를 지우고 로그인한다', async () => {
    const login = vi.fn(async () => {});
    const prefs = renderLogin({ session: stubSession({ login }) });

    await userEvent.click(
      screen.getByRole('button', { name: '다른 사람으로 로그인' })
    );

    expect(login).toHaveBeenCalledWith(undefined, 'login');
    expect(readLastWorker(prefs)).toBeNull();
    expect(
      screen.getByRole('heading', { name: /로그인하고\s*시작할까요/ })
    ).toBeInTheDocument();
  });

  it('다른 사람으로 로그인이 실패한 뒤 다시 눌러도 계정을 새로 묻는다', async () => {
    const login = vi
      .fn<Session['login']>()
      .mockRejectedValueOnce(new Error('timeout'))
      .mockResolvedValue(undefined);
    renderLogin({ session: stubSession({ login }) });

    await userEvent.click(
      screen.getByRole('button', { name: '다른 사람으로 로그인' })
    );
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(login).toHaveBeenLastCalledWith(undefined, 'login');
  });

  it('로그인이 실패하면 다시 누르라고 알린다', async () => {
    const login = vi.fn(async () => {
      throw new Error('boom');
    });
    renderLogin({ session: stubSession({ login }) });

    await userEvent.click(screen.getByRole('button', { name: '로그인' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      '로그인하지 못했어요 · 다시 눌러 주세요'
    );
    expect(screen.getByRole('button', { name: '로그인' })).toBeEnabled();
  });

  it('스테이션은 아래 띠의 일 자리를 비워 두고, 설정은 로그인 전에도 열린다', async () => {
    renderLogin();

    const tabs = screen.getByRole('list', { name: '작업' });
    expect(tabs).toHaveTextContent('출고입고적치반품찾기');
    expect(
      screen.queryByRole('link', { name: '출고' })
    ).not.toBeInTheDocument();
    expect(await screen.findByText('앱 0.1.242')).toBeInTheDocument();

    await userEvent.click(screen.getByRole('button', { name: '설정' }));

    expect(screen.getByRole('dialog', { name: '설정' })).toBeInTheDocument();
  });

  it('핸디는 아래 띠가 없다', () => {
    renderLogin({ station: false });

    expect(
      screen.queryByRole('list', { name: '작업' })
    ).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '로그인' })).toBeInTheDocument();
  });
});
