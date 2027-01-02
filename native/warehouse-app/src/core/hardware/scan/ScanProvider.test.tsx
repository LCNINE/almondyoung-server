import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import { ScanProvider } from './ScanProvider';
import {
  useScanner,
  useScanEmit,
  useScanObserver,
  useCommandScans,
  useHumanKeys,
} from './useScanner';
import { preventScanEnterActivation } from './hidScanBoundary';
import { scanHid } from './__fixtures__/hid';

function Probe({ onScan }: { onScan: (code: string) => void }) {
  useScanner((e) => onScan(e.code));
  return null;
}

function fireKey(key: string) {
  window.dispatchEvent(new KeyboardEvent('keydown', { key }));
}

it('명시적으로 허용한 영역은 버튼 실행을 막은 Enter를 HID로 한 번 전달한다', () => {
  const scan = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={scan} />
      <div onKeyDown={(e) => preventScanEnterActivation(e.nativeEvent)}>
        <button>스캔 영역</button>
      </div>
    </ScanProvider>
  );
  const button = screen.getByRole('button', { name: '스캔 영역' });
  scanHid(button, 'B-05-03', 'NumpadEnter');
  expect(scan.mock.calls).toEqual([['B-05-03']]);
});

it('허용하지 않은 확인창과 하위 컨트롤이 취소한 Enter는 계속 무시한다', () => {
  const scan = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={scan} />
      <div
        onKeyDown={(e) => {
          if (e.key === 'Enter') e.preventDefault();
        }}
      >
        <button>확인창</button>
      </div>
      <div onKeyDown={(e) => preventScanEnterActivation(e.nativeEvent)}>
        <button
          onKeyDown={(e) => {
            if (e.key === 'Enter') e.preventDefault();
          }}
        >
          하위 차단
        </button>
      </div>
    </ScanProvider>
  );
  scanHid(screen.getByRole('button', { name: '확인창' }), 'B-05-03');
  scanHid(screen.getByRole('button', { name: '하위 차단' }), 'B-05-03');
  expect(scan).not.toHaveBeenCalled();
});

it('허용한 영역 안에서도 입력칸과 작업 잠금은 스캔을 받지 않는다', () => {
  const scan = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={scan} />
      <div onKeyDown={(e) => preventScanEnterActivation(e.nativeEvent)}>
        <input aria-label="수량" />
        <textarea aria-label="메모" />
        <select aria-label="선택" />
        <div contentEditable aria-label="편집" />
        <div inert>
          <button>잠금</button>
        </div>
        <button>정상</button>
      </div>
    </ScanProvider>
  );
  // jsdom does not implement the browser's isContentEditable getter.
  Object.defineProperty(screen.getByLabelText('편집'), 'isContentEditable', {
    value: true,
  });
  for (const target of [
    screen.getByLabelText('수량'),
    screen.getByLabelText('메모'),
    screen.getByLabelText('선택'),
    screen.getByLabelText('편집'),
    screen.getByText('잠금'),
  ])
    scanHid(target, 'B-05-03');
  expect(scan).not.toHaveBeenCalled();
  scanHid(screen.getByRole('button', { name: '정상' }), 'C-09-01');
  expect(scan.mock.calls).toEqual([['C-09-01']]);
});

it('일반 Enter와 짧은 입력은 허용한 영역에서도 스캔이 아니다', () => {
  const scan = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={scan} />
      <div onKeyDown={(e) => preventScanEnterActivation(e.nativeEvent)}>
        <button>영역</button>
      </div>
    </ScanProvider>
  );
  const target = screen.getByRole('button', { name: '영역' });
  expect(fireEvent.keyDown(target, { key: 'Enter' })).toBe(false);
  scanHid(target, '12');
  expect(scan).not.toHaveBeenCalled();
});

describe('ScanProvider', () => {
  it('delivers a HID burst as one ScanEvent', () => {
    const onScan = vi.fn();
    render(
      <ScanProvider>
        <Probe onScan={onScan} />
      </ScanProvider>
    );
    for (const k of ['9', '9', '1', '2', 'Enter']) fireKey(k);
    expect(onScan).toHaveBeenCalledWith('9912');
  });
});

it('검색·수량 입력과 Enter를 상품 스캔으로 소비하지 않는다', () => {
  const onScan = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={onScan} />
      <input aria-label="검색" />
    </ScanProvider>
  );
  const input = screen.getByLabelText('검색');
  for (const key of ['9', '9', '1', '2', 'Enter'])
    fireEvent.keyDown(input, { key });
  expect(onScan).not.toHaveBeenCalled();
  for (const key of ['8', '8', '0', '1', 'Enter']) fireKey(key);
  expect(onScan.mock.calls).toEqual([['8801']]);
});
it('완료된 HID 스캔의 Enter는 포커스된 업무 버튼을 누르지 않는다', () => {
  const scan = vi.fn();
  const click = vi.fn();
  render(
    <ScanProvider>
      <Probe onScan={scan} />
      <button onClick={click}>입고 등록</button>
    </ScanProvider>
  );
  const button = screen.getByRole('button', { name: '입고 등록' });
  button.focus();
  for (const key of ['9', '9', '1', '2']) fireEvent.keyDown(button, { key });
  const enter = new KeyboardEvent('keydown', {
    key: 'Enter',
    bubbles: true,
    cancelable: true,
  });
  button.dispatchEvent(enter);
  expect(scan).toHaveBeenCalledWith('9912');
  expect(enter.defaultPrevented).toBe(true);
  expect(click).not.toHaveBeenCalled();
});

function CommandProbe({ onCommand }: { onCommand: (code: string) => void }) {
  useCommandScans(onCommand);
  return null;
}

function scanKeys(code: string) {
  for (const key of [...code, 'Enter']) fireKey(key);
}

describe('명령 바코드(스테이션 UI 스펙 §5.3)', () => {
  it('% 로 시작하는 스캔은 일반 구독자에게 가지 않고 명령 수신처로 간다', () => {
    const scan = vi.fn();
    const command = vi.fn();
    render(
      <ScanProvider>
        <Probe onScan={scan} />
        <CommandProbe onCommand={command} />
      </ScanProvider>
    );
    scanKeys('%90%07');
    scanKeys('8801234');
    expect(command.mock.calls).toEqual([['%90%07']]);
    expect(scan.mock.calls).toEqual([['8801234']]);
  });

  it('명령 수신처가 없으면(핸드헬드) 명령 스캔은 버린다 — 송장·상품 조회로 새지 않는다', () => {
    const scan = vi.fn();
    render(
      <ScanProvider>
        <Probe onScan={scan} />
      </ScanProvider>
    );
    scanKeys('%90%03');
    expect(scan).not.toHaveBeenCalled();
  });

  it('카메라 스캔(emit)도 같은 규칙을 따른다', () => {
    const scan = vi.fn();
    const command = vi.fn();
    function Camera() {
      const emit = useScanEmit();
      return (
        <button
          onClick={() => emit({ code: '%90%01', source: 'camera', at: 0 })}
        >
          카메라
        </button>
      );
    }
    render(
      <ScanProvider>
        <Probe onScan={scan} />
        <CommandProbe onCommand={command} />
        <Camera />
      </ScanProvider>
    );
    fireEvent.click(screen.getByRole('button', { name: '카메라' }));
    expect(command).toHaveBeenCalledWith('%90%01');
    expect(scan).not.toHaveBeenCalled();
  });

  it('observe 는 같은 스캔의 일반 구독자보다 먼저 받는다', () => {
    const order: string[] = [];
    function Observer() {
      useScanObserver(() => order.push('observer'));
      return null;
    }
    // 일반 구독자를 먼저 마운트해도(effect 는 자식부터 돈다) observe 가 앞선다
    render(
      <ScanProvider>
        <Probe onScan={() => order.push('subscriber')} />
        <Observer />
      </ScanProvider>
    );
    scanKeys('8801234');
    expect(order).toEqual(['observer', 'subscriber']);
  });
});

function KeysProbe({ onKey }: { onKey: (key: string) => void }) {
  useHumanKeys(onKey);
  return null;
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('사람 키 채널(스펙 §5.6)', () => {
  it('사람이 친 숫자와 Enter 는 사람 키로 오고 스캔으로 오지 않는다', async () => {
    const onKey = vi.fn();
    const onScan = vi.fn();
    render(
      <ScanProvider>
        <KeysProbe onKey={onKey} />
        <Probe onScan={onScan} />
      </ScanProvider>
    );
    fireKey('7');
    await wait(80);
    fireKey('Enter');
    expect(onKey.mock.calls).toEqual([['7'], ['Enter']]);
    expect(onScan).not.toHaveBeenCalled();
  });

  it('스캐너 묶음은 사람 키를 내지 않는다', async () => {
    const onKey = vi.fn();
    const onScan = vi.fn();
    render(
      <ScanProvider>
        <KeysProbe onKey={onKey} />
        <Probe onScan={onScan} />
      </ScanProvider>
    );
    for (const key of [...'8801234', 'Enter']) fireKey(key);
    await wait(80);
    expect(onScan).toHaveBeenCalledWith('8801234');
    expect(onKey).not.toHaveBeenCalled();
  });

  it('Shift 가 끼인 스캐너 묶음도 사람 키를 내지 않는다', async () => {
    const onKey = vi.fn();
    render(
      <ScanProvider>
        <KeysProbe onKey={onKey} />
      </ScanProvider>
    );
    for (const key of ['Shift', 'A', 'B', 'Shift', '-', '1', '2', 'Enter'])
      fireKey(key);
    await wait(80);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('입력칸에서 친 키는 입력칸이 받는다 — 사람 키로 오지 않는다', async () => {
    const onKey = vi.fn();
    render(
      <ScanProvider>
        <KeysProbe onKey={onKey} />
        <input aria-label="칸" />
      </ScanProvider>
    );
    const input = screen.getByLabelText('칸');
    input.focus();
    fireEvent.keyDown(input, { key: '7' });
    await wait(80);
    expect(onKey).not.toHaveBeenCalled();
  });

  it('null 을 주면 구독하지 않고, 켰다 끄면 따라간다', () => {
    const onKey = vi.fn();
    let setOn: (v: boolean) => void = () => {};
    function Toggle() {
      const [on, set] = useState(false);
      setOn = set;
      useHumanKeys(on ? onKey : null);
      return null;
    }
    render(
      <ScanProvider>
        <Toggle />
      </ScanProvider>
    );
    fireKey('Escape');
    expect(onKey).not.toHaveBeenCalled();
    act(() => setOn(true));
    fireKey('Escape');
    expect(onKey.mock.calls).toEqual([['Escape']]);
    act(() => setOn(false));
    fireKey('Backspace');
    expect(onKey.mock.calls).toEqual([['Escape']]);
  });
});

describe('사람 키 독점(열린 창)', () => {
  function Exclusive({ onKey }: { onKey: (key: string) => void }) {
    useHumanKeys(onKey, { exclusive: true });
    return null;
  }

  it('독점 구독이 있는 동안 다른 구독자는 키를 받지 않고, 풀리면 다시 받는다', () => {
    const behind = vi.fn();
    const dialog = vi.fn();
    let setOpen: (v: boolean) => void = () => {};
    function Toggle() {
      const [open, set] = useState(true);
      setOpen = set;
      return open ? <Exclusive onKey={dialog} /> : null;
    }
    render(
      <ScanProvider>
        <KeysProbe onKey={behind} />
        <Toggle />
      </ScanProvider>
    );
    fireKey('Escape');
    expect(dialog.mock.calls).toEqual([['Escape']]);
    expect(behind).not.toHaveBeenCalled();
    act(() => setOpen(false));
    fireKey('Escape');
    expect(behind.mock.calls).toEqual([['Escape']]);
    expect(dialog).toHaveBeenCalledTimes(1);
  });
});
