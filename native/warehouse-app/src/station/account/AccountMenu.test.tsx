import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { SessionProvider } from '../../app/session-context';
import { WarehouseProvider } from '../../app/warehouse-context';
import type { Session } from '../../core/auth/session';
import { ApiClientProvider } from '../../core/data/ApiClientProvider';
import type { ApiClient } from '../../core/data/httpClient';
import {
  ScanProvider,
  useScanBus,
} from '../../core/hardware/scan/ScanProvider';
import { useHumanKeys } from '../../core/hardware/scan/useScanner';
import { stationPrefs } from '../../stock/__fixtures__/renderStock';
import { AccountMenu } from './AccountMenu';

const logout = vi.fn(async () => {});
const onKey = vi.fn();
const session: Session = {
  bootstrap: async () => {},
  isAuthenticated: () => true,
  getAccessToken: async () => 'tok',
  login: async () => {},
  logout,
  subscribe: () => () => {},
  identity: async () => ({ id: 'u-1', name: '정중식', loginId: 'worker01' }),
};

beforeEach(() => {
  logout.mockReset().mockResolvedValue(undefined);
  onKey.mockReset();
});

function Behind() {
  const bus = useScanBus();
  useHumanKeys(onKey);

  return (
    <button
      type="button"
      data-bar-toggle
      onClick={() => bus.emit({ code: '8801', source: 'hid', at: 0 })}
    >
      스캔
    </button>
  );
}

async function setup(props: Partial<Parameters<typeof AccountMenu>[0]> = {}) {
  const request = async () => [
    { id: 'w-1', name: '부천 창고' },
    { id: 'w-2', name: '중국 창고' },
  ];
  render(
    <SessionProvider session={session}>
      <QueryClientProvider client={new QueryClient()}>
        <ApiClientProvider
          client={{ request: request as unknown as ApiClient['request'] }}
        >
          <WarehouseProvider prefs={stationPrefs()}>
            <ScanProvider>
              <AccountMenu className="" {...props} />
              <Behind />
            </ScanProvider>
          </WarehouseProvider>
        </ApiClientProvider>
      </QueryClientProvider>
    </SessionProvider>
  );
  const user = userEvent.setup();
  await user.click(await screen.findByRole('button', { name: /정중식$/ }));
  await screen.findByText('아이디 worker01');

  return user;
}

const panel = () => screen.queryByRole('dialog', { name: '계정과 창고' });

describe('계정 메뉴', () => {
  it('창고를 고르면 바로 바뀌고 창이 닫힌다', async () => {
    const user = await setup();

    await user.click(await screen.findByRole('button', { name: '중국 창고' }));

    expect(panel()).toBeNull();
    expect(
      screen.getByRole('button', { name: '중국 창고 정중식' })
    ).toBeInTheDocument();
  });

  it('다른 계정으로 바꾸기 전에 한 번 묻고, 실패하면 알린다', async () => {
    logout.mockRejectedValueOnce(new Error('x'));
    const user = await setup();
    const ask = () =>
      screen.getByRole('button', { name: '다른 계정으로 로그인' });

    await user.click(ask());
    await user.click(screen.getByRole('button', { name: '취소' }));
    expect(logout).not.toHaveBeenCalled();

    await user.click(ask());
    await user.click(screen.getByRole('button', { name: '로그아웃' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      '로그아웃하지 못했어요'
    );
    expect(logout).toHaveBeenCalledTimes(1);
  });

  it('열려 있는 동안 뒤 화면은 키를 받지 않고, 스캔하면 닫힌다', async () => {
    const user = await setup();

    await user.keyboard('1');
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(onKey).not.toHaveBeenCalled();

    await user.click(screen.getByRole('button', { name: '스캔' }));
    await waitFor(() => expect(panel()).toBeNull());
  });

  it('검수 중이면 계정을 바꿀 수 없는 까닭을 보인다', async () => {
    await setup({
      hasWarehouses: false,
      lockedText: '검수를 마치면 바꿀 수 있어요',
    });

    expect(
      screen.getByRole('button', { name: /다른 계정으로 로그인/ })
    ).toBeDisabled();
    expect(screen.queryByText('작업 창고')).toBeNull();
  });
});
