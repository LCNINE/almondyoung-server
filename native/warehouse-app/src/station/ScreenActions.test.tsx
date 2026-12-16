import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { ActionRegistryProvider, useStationActions } from './ActionRegistry';
import type { StationAction } from './actions';
import { FunctionKeyBar } from './FunctionKeyBar';
import { ScreenActions } from './ScreenActions';
import { ShellChromeContext } from '../core/design/shellChrome';

const qty = vi.fn();
const force = vi.fn();
const ACTIONS: StationAction[] = [
  { id: 'qty', key: 'F7', label: '수량', enabled: true, run: () => qty() },
  { id: 'all', key: 'F8', label: '전량', enabled: true, run: () => {} },
  { id: 'off', key: 'F9', label: '결품', enabled: false, run: () => {} },
  {
    id: 'force',
    key: 'F10',
    label: '강제 출고',
    enabled: true,
    run: () => force(),
  },
  { id: 'esc', key: 'Escape', label: '내려놓기', enabled: true, run: () => {} },
];

function Screen({ ids, danger }: { ids: string[]; danger?: string[] }) {
  useStationActions(ACTIONS);

  return <ScreenActions ids={ids} danger={danger} />;
}

function Toggle() {
  const [on, setOn] = useState(true);

  return (
    <>
      <button type="button" onClick={() => setOn(false)}>
        끄기
      </button>
      {on && <ScreenActions ids={['qty']} />}
    </>
  );
}

function renderWith(node: React.ReactNode) {
  render(
    <ActionRegistryProvider>
      {node}
      <FunctionKeyBar />
    </ActionRegistryProvider>
  );
}

describe('ScreenActions', () => {
  it('모바일이면 화면에 버튼을 그리지 않고 아래 작업 버튼 줄에 키 글자 없이 모은다', async () => {
    render(
      <ShellChromeContext.Provider
        value={{ hidesHomeBack: true, mobile: true }}
      >
        <ActionRegistryProvider>
          <Screen ids={['qty', 'esc']} danger={['force']} />
          <FunctionKeyBar />
        </ActionRegistryProvider>
      </ShellChromeContext.Provider>
    );

    const bar = await screen.findByRole('toolbar', { name: '작업 버튼' });
    fireEvent.click(within(bar).getByRole('button', { name: '수량' }));
    expect(qty).toHaveBeenCalled();
    expect(
      within(bar).getByRole('button', { name: '강제 출고' })
    ).toBeInTheDocument();
    expect(
      within(bar).getByRole('button', { name: '내려놓기' })
    ).toBeInTheDocument();
    expect(within(bar).queryByRole('button', { name: '결품' })).toBeNull();
    expect(screen.getAllByRole('button', { name: '수량' })).toHaveLength(1);
  });

  it('화면에 그린 동작은 버튼으로 보이고 기능키 바에서는 빠진다', async () => {
    renderWith(<Screen ids={['qty', 'esc']} />);

    expect(
      await screen.findByRole('button', { name: '수량 F7' })
    ).toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: '내려놓기 Esc' })
    ).toBeInTheDocument();
    const bar = screen.getByRole('toolbar', { name: '기능키' });
    expect(within(bar).queryByRole('button', { name: /수량/ })).toBeNull();
    expect(
      within(bar).getByRole('button', { name: /전량/ })
    ).toBeInTheDocument();
  });

  it('버튼을 누르면 같은 동작이 한 번 돈다', async () => {
    qty.mockReset();
    renderWith(<Screen ids={['qty']} />);

    fireEvent.click(await screen.findByRole('button', { name: '수량 F7' }));

    expect(qty).toHaveBeenCalledTimes(1);
  });

  it('꺼진 동작은 보이되 누를 수 없다', async () => {
    renderWith(<Screen ids={['off']} />);

    expect(
      await screen.findByRole('button', { name: '결품 F9' })
    ).toBeDisabled();
  });

  it('위험한 동작은 오른쪽 끝에 빨간 테두리로', async () => {
    renderWith(<Screen ids={['qty']} danger={['force']} />);
    const buttons = await screen.findAllByRole('button', { name: /F7|F10/ });

    expect(buttons.at(-1)).toHaveAccessibleName('강제 출고 F10');
    expect(buttons.at(-1)?.getAttribute('data-danger')).toBe('true');
  });

  it('화면이 모든 동작을 그리면 기능키 바는 그려지지 않는다', async () => {
    renderWith(
      <Screen ids={['qty', 'all', 'off', 'esc']} danger={['force']} />
    );

    await screen.findByRole('button', { name: '수량 F7' });
    expect(screen.queryByRole('toolbar', { name: '기능키' })).toBeNull();
  });

  it('화면 버튼이 사라지면 그 동작은 기능키 바로 돌아온다', async () => {
    function Both() {
      useStationActions(ACTIONS);

      return <Toggle />;
    }
    renderWith(<Both />);
    await screen.findByRole('button', { name: '수량 F7' });
    fireEvent.click(screen.getByRole('button', { name: '끄기' }));

    const bar = await screen.findByRole('toolbar', { name: '기능키' });
    expect(
      within(bar).getByRole('button', { name: /수량/ })
    ).toBeInTheDocument();
  });
});
