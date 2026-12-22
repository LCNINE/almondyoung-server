/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
  within,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useCallback, useState } from 'react';
import { toast } from 'sonner';
import {
  addGroup,
  addValues,
  sortedValues,
  type Options,
} from '../model/option-edits';
import { OptionGroups } from './option-groups';

jest.mock('sonner', () => ({
  toast: Object.assign(jest.fn(), { error: jest.fn() }),
}));

const CHIP = 100;
const changed = jest.fn();
let current: Options;
let clipWidth = 1000;

class FakePointerEvent extends MouseEvent {
  readonly isPrimary: boolean;
  readonly pointerType: string;

  constructor(type: string, init: PointerEventInit = {}) {
    super(type, init);
    this.isPrimary = init.isPrimary ?? false;
    this.pointerType = init.pointerType ?? 'mouse';
  }
}

function rect(x: number, y: number, width: number, height: number): DOMRect {
  const box = {
    x,
    y,
    width,
    height,
    left: x,
    top: y,
    right: x + width,
    bottom: y + height,
  };

  return { ...box, toJSON: () => box };
}

beforeAll(() => {
  Object.defineProperty(window, 'PointerEvent', { value: FakePointerEvent });
  global.ResizeObserver = class {
    observe() {}
    unobserve() {}
    disconnect() {}
  };
  Element.prototype.scrollIntoView = jest.fn();
  Element.prototype.getBoundingClientRect = function () {
    const chip = this.closest('[data-option-value]');

    if (chip?.parentElement) {
      const chips = [
        ...chip.parentElement.querySelectorAll('[data-option-value]'),
      ];

      return rect(chips.indexOf(chip) * CHIP, 0, CHIP - 8, 40);
    }

    return this.hasAttribute('data-clip')
      ? rect(0, 0, clipWidth, 500)
      : rect(0, 0, 0, 0);
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  clipWidth = 1000;
});

afterEach(cleanup);

function optionsOf(...groups: string[][]): Options {
  return groups.reduce<Options>(
    (options, names) => {
      const next = addGroup(options);

      return addValues(
        next,
        next.groups[next.groups.length - 1].clientId,
        names
      );
    },
    { groups: [], rows: [] }
  );
}

function Harness({
  initial,
  readOnly,
}: {
  initial: Options;
  readOnly: boolean;
}) {
  const [options, setOptions] = useState(initial);
  current = options;

  const change = useCallback((update: (options: Options) => Options) => {
    changed();
    current = update(current);
    setOptions(current);
  }, []);

  return (
    <div data-clip style={{ overflowX: 'auto' }}>
      <OptionGroups
        groups={options.groups}
        readOnly={readOnly}
        onChange={change}
      />
    </div>
  );
}

function mount(initial: Options, readOnly = false) {
  current = initial;
  render(<Harness initial={initial} readOnly={readOnly} />);
}

function names(index = 0) {
  return sortedValues(current.groups[index]).map((value) => value.displayName);
}

function isAction(value: unknown): value is { onClick: () => void } {
  return typeof value === 'object' && value !== null && 'onClick' in value;
}

function undo() {
  const action = jest.mocked(toast).mock.lastCall?.[1]?.action;

  if (!isAction(action)) {
    throw new Error('undo action is missing');
  }

  act(() => action.onClick());
}

function addField() {
  return screen.getByPlaceholderText(/값 쓰기/);
}

const NUMBERS = ['001', '002', '003', '004', '005', '006', '007', '008'];

describe('옵션 값 넣기', () => {
  it('한글 조합 중의 Enter 는 조합이 끝난 뒤 한 번만 넣는다', async () => {
    mount(optionsOf([]));
    fireEvent.compositionStart(addField());
    fireEvent.change(addField(), { target: { value: '핑크' } });
    fireEvent.keyDown(addField(), { key: 'Enter', isComposing: true });

    expect(names()).toEqual([]);

    fireEvent.compositionEnd(addField());
    fireEvent.keyDown(addField(), { key: 'Enter' });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(names()).toEqual(['핑크']);
  });

  it('조합이 끝난 뒤 Enter 가 다시 오지 않아도 넣는다', async () => {
    mount(optionsOf([]));
    fireEvent.change(addField(), { target: { value: '핑크' } });
    fireEvent.keyDown(addField(), { key: 'Enter', isComposing: true });
    fireEvent.compositionEnd(addField());
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });

    expect(names()).toEqual(['핑크']);
  });

  it('쉼표를 쓰면 앞의 값이 들어가고, 추가를 누르면 나머지가 들어간다', () => {
    mount(optionsOf([]));
    fireEvent.change(addField(), { target: { value: 'S, M, L' } });

    expect(names()).toEqual(['S', 'M']);

    fireEvent.click(screen.getByText('추가'));

    expect(names()).toEqual(['S', 'M', 'L']);
  });

  it('엑셀 여러 줄을 붙여넣으면 한 번에 들어간다', () => {
    mount(optionsOf(['핑크']));
    fireEvent.paste(addField(), {
      clipboardData: { getData: () => '핑크\r\n블랙\r\n화이트\r\n' },
    });

    expect(names()).toEqual(['핑크', '블랙', '화이트']);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('이미 있는 값이면 알려 준다', () => {
    mount(optionsOf(['핑크']));
    fireEvent.change(addField(), { target: { value: '핑크' } });
    fireEvent.keyDown(addField(), { key: 'Enter' });

    expect(names()).toEqual(['핑크']);
    expect(toast).toHaveBeenCalledWith('이미 있는 옵션 값이에요.');
  });
});

describe('옵션 종류', () => {
  it('값이 있으면 지우기 전에 묻고, 취소하면 그대로다', () => {
    mount(optionsOf(['핑크', '블랙']));
    fireEvent.click(screen.getByText('종류 지우기'));
    const dialog = screen.getByRole('alertdialog');

    expect(
      within(dialog).getByText('이 옵션 값을 모두 지울까요?')
    ).toBeTruthy();

    fireEvent.click(within(dialog).getByText('취소'));

    expect(names()).toEqual(['핑크', '블랙']);

    fireEvent.click(screen.getByText('종류 지우기'));
    fireEvent.click(screen.getByText('모두 지우기'));

    expect(current.groups).toHaveLength(0);

    undo();

    expect(names()).toEqual(['핑크', '블랙']);
  });

  it('빈 종류는 바로 지운다', () => {
    mount(optionsOf([]));
    fireEvent.click(screen.getByText('종류 지우기'));

    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(current.groups).toHaveLength(0);
  });

  it('셋까지만 더할 수 있다', () => {
    mount(optionsOf(['가'], ['나']));
    fireEvent.click(screen.getByText(/다른 옵션 종류 더하기/));

    expect(current.groups).toHaveLength(3);
    expect(screen.queryByText(/다른 옵션 종류 더하기/)).toBeNull();
  });

  it('15개를 넘으면 8개만 보이고 더 보기로 펼친다', () => {
    mount(optionsOf(Array.from({ length: 16 }, (_, index) => `값${index}`)));

    expect(screen.getAllByLabelText(/^옵션 이름/)).toHaveLength(8);

    fireEvent.click(screen.getByText('8개 더 보기'));

    expect(screen.getAllByLabelText(/^옵션 이름/)).toHaveLength(16);
  });

  it('고칠 권한이 없으면 값만 보인다', () => {
    mount(optionsOf(['가', '나', '다']), true);

    expect(screen.queryByText('종류 지우기')).toBeNull();
    expect(screen.queryByText('추가')).toBeNull();
    expect(screen.queryByText('이름순으로 정렬')).toBeNull();
    expect(screen.queryByLabelText('가 지우기')).toBeNull();
    expect(screen.queryByLabelText('가 순서 바꾸기')).toBeNull();
  });
});

describe('순서 바꾸기', () => {
  async function wait() {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 60));
    });
  }

  async function drag(from: number, x: number, y = 20, pointerType = 'mouse') {
    const input = screen.getAllByLabelText(/^옵션 이름/)[from];
    const start = {
      clientX: from * CHIP + 30,
      clientY: 20,
      button: 0,
      isPrimary: true,
      pointerType,
    };

    fireEvent.pointerDown(input, start);
    fireEvent.pointerMove(document, {
      ...start,
      clientX: start.clientX + 15,
    });
    await wait();
    fireEvent.pointerMove(document, { ...start, clientX: x, clientY: y });
    await wait();
  }

  async function drop(x: number, y = 20) {
    fireEvent.pointerUp(document, { clientX: x, clientY: y, isPrimary: true });
    await wait();
  }

  it('이름을 누르기만 하면 순서는 그대로고 이름 칸에 초점이 간다', async () => {
    mount(optionsOf(NUMBERS));
    const input = screen.getByLabelText('옵션 이름 001');
    await userEvent.click(input);

    expect(document.activeElement).toBe(input);
    expect(names()).toEqual(NUMBERS);
    expect(changed).not.toHaveBeenCalled();
  });

  it('오른쪽 절반에 놓으면 그 뒤로 간다. 놓을 때 한 번만 바꾸고 되돌릴 수 있다', async () => {
    mount(optionsOf(NUMBERS));
    await drag(0, 6 * CHIP + 70);

    expect(changed).not.toHaveBeenCalled();
    expect(
      screen
        .getByLabelText('옵션 이름 007')
        .closest('[data-option-value]')
        ?.getAttribute('data-drop')
    ).toBe('after');

    await drop(6 * CHIP + 70);

    expect(names()).toEqual([
      '002',
      '003',
      '004',
      '005',
      '006',
      '007',
      '001',
      '008',
    ]);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '001을 007 뒤로 옮겼어요.'
    );

    undo();

    expect(names()).toEqual(NUMBERS);
  });

  it('왼쪽 절반에 놓으면 그 앞으로 간다', async () => {
    mount(optionsOf(NUMBERS));
    await drag(7, 10);
    await drop(10);

    expect(names()).toEqual(['008', ...NUMBERS.slice(0, 7)]);
    expect(jest.mocked(toast).mock.lastCall?.[0]).toBe(
      '008을 맨 앞으로 옮겼어요.'
    );
  });

  it('바깥에 놓으면 그대로다', async () => {
    mount(optionsOf(NUMBERS));
    await drag(0, 6 * CHIP + 70, 300);
    await drop(6 * CHIP + 70, 300);

    expect(names()).toEqual(NUMBERS);
    expect(changed).not.toHaveBeenCalled();
  });

  it('스크롤에 가려진 자리에 놓으면 그대로다', async () => {
    clipWidth = 500;
    mount(optionsOf(NUMBERS));
    await drag(0, 6 * CHIP + 70);
    await drop(6 * CHIP + 70);

    expect(names()).toEqual(NUMBERS);
  });

  it('끄는 중에 Esc 를 누르면 그대로다', async () => {
    mount(optionsOf(NUMBERS));
    await drag(0, 6 * CHIP + 70);
    fireEvent.keyDown(document, { key: 'Escape', code: 'Escape' });
    await wait();
    await drop(6 * CHIP + 70);

    expect(names()).toEqual(NUMBERS);
  });

  it('이름을 고치는 중이거나 터치면 이름 칸에서는 끌리지 않는다', async () => {
    mount(optionsOf(NUMBERS));
    await drag(0, 6 * CHIP + 70, 20, 'touch');
    await drop(6 * CHIP + 70);

    expect(names()).toEqual(NUMBERS);

    screen.getByLabelText('옵션 이름 001').focus();
    await drag(0, 6 * CHIP + 70);
    await drop(6 * CHIP + 70);

    expect(names()).toEqual(NUMBERS);
  });

  async function press(code: string) {
    fireEvent.keyDown(document.activeElement ?? document, { key: code, code });
    await wait();
  }

  it('점 여섯 개에서 키보드로 옮긴다', async () => {
    mount(optionsOf(NUMBERS));
    screen.getByLabelText('001 순서 바꾸기').focus();
    await press('Space');
    await press('ArrowRight');
    await press('ArrowRight');

    expect(changed).not.toHaveBeenCalled();

    await press('Space');

    expect(names().slice(0, 4)).toEqual(['002', '003', '001', '004']);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('키보드로 옮기다 Esc 를 누르면 원래 순서다', async () => {
    mount(optionsOf(NUMBERS));
    screen.getByLabelText('002 순서 바꾸기').focus();
    await press('Space');
    await press('ArrowRight');
    await press('Escape');

    expect(names()).toEqual(NUMBERS);
    expect(changed).not.toHaveBeenCalled();
  });

  it('이름순 정렬은 숫자를 크기로 비교하고 되돌릴 수 있다', () => {
    mount(optionsOf(['10호', '2호', '1호']));
    fireEvent.click(screen.getByText('이름순으로 정렬'));

    expect(names()).toEqual(['1호', '2호', '10호']);

    undo();

    expect(names()).toEqual(['10호', '2호', '1호']);
  });

  it('값이 둘이면 정렬 버튼이 없다', () => {
    mount(optionsOf(['나', '가']));

    expect(screen.queryByText('이름순으로 정렬')).toBeNull();
  });
});
