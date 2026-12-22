import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { StockWindow } from '../../stock/StockWindow';
import { Select } from './Select';

const OPTIONS = [
  { value: 'a', name: '부천' },
  { value: 'b', name: '중국' },
  { value: 'c', name: '반품' },
];

function setup(props: Partial<Parameters<typeof Select>[0]> = {}) {
  const onChange = vi.fn();
  render(
    <div style={{ overflow: 'hidden' }}>
      <Select
        label="창고"
        value="a"
        options={OPTIONS}
        onChange={onChange}
        {...props}
      />
    </div>
  );

  return { onChange, button: screen.getByRole('button', { name: '창고' }) };
}

describe('Select', () => {
  it('누르면 목록이 열리고 지금 값에만 ✓ 가 붙는다', async () => {
    const { button } = setup();

    expect(button).toHaveTextContent('부천');
    expect(button).toHaveAttribute('aria-haspopup', 'listbox');
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('listbox')).toBeNull();

    await userEvent.click(button);

    expect(button).toHaveAttribute('aria-expanded', 'true');
    const current = screen.getByRole('option', { name: /부천/ });
    expect(current).toHaveAttribute('aria-selected', 'true');
    expect(current).toHaveTextContent('✓');
    expect(screen.getByRole('option', { name: /중국/ })).not.toHaveTextContent(
      '✓'
    );
  });

  it('부모가 넘침을 감춰도 목록은 그 밖에 그린다', async () => {
    const { button } = setup();

    await userEvent.click(button);

    expect(button.parentElement?.contains(screen.getByRole('listbox'))).toBe(
      false
    );
  });

  it('항목을 누르면 한 번 알리고 닫힌다', async () => {
    const { button, onChange } = setup();

    await userEvent.click(button);
    await userEvent.click(screen.getByRole('option', { name: /중국/ }));

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('b');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('바깥을 누르거나 Esc 를 누르면 닫힌다', async () => {
    const { button } = setup();

    await userEvent.click(button);
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole('listbox')).toBeNull();

    await userEvent.click(button);
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('화살표로 옮긴 항목이 보이게 목록을 굴린다', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    const { button } = setup();

    button.focus();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}');

    expect(scrolled).toHaveBeenLastCalledWith({ block: 'nearest' });
    expect(scrolled.mock.contexts.at(-1)).toBe(
      screen.getByRole('option', { name: /중국/ })
    );
    Reflect.deleteProperty(Element.prototype, 'scrollIntoView');
  });

  it('창 안에서 목록이 열려 있으면 Esc 는 목록만 닫는다', async () => {
    const onClose = vi.fn();
    render(
      <StockWindow title="창" footer={null} onClose={onClose}>
        <Select label="양식" value="a" options={OPTIONS} onChange={vi.fn()} />
      </StockWindow>
    );

    await userEvent.click(screen.getByRole('button', { name: '양식' }));
    fireEvent.keyDown(window, { key: 'Escape' });

    expect(screen.queryByRole('listbox')).toBeNull();
    expect(onClose).not.toHaveBeenCalled();

    fireEvent.keyDown(window, { key: 'Escape' });

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('아래 화살표 두 번과 Enter 로 세 번째를 고른다', async () => {
    const { button, onChange } = setup();

    button.focus();
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('listbox')).toBeInTheDocument();
    await userEvent.keyboard('{ArrowDown}{ArrowDown}{Enter}');

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith('c');
    expect(screen.queryByRole('listbox')).toBeNull();
  });

  it('고를 수 없는 항목은 눌러도 건너뛴다', async () => {
    const { button, onChange } = setup({
      options: [
        { value: 'a', name: '부천' },
        { value: 'b', name: '중국', disabled: true },
        { value: 'c', name: '반품' },
      ],
    });

    await userEvent.click(button);
    expect(screen.getByRole('option', { name: /중국/ })).toBeDisabled();
    button.focus();
    await userEvent.keyboard('{ArrowDown}{Enter}');

    expect(onChange).toHaveBeenCalledWith('c');
  });

  it('글자 배열도 그대로 값과 이름으로 쓴다', async () => {
    const { button, onChange } = setup({
      value: '여성',
      options: ['여성', '끄기'],
    });

    expect(button).toHaveTextContent('여성');
    await userEvent.click(button);
    await userEvent.click(screen.getByRole('option', { name: /끄기/ }));

    expect(onChange).toHaveBeenCalledWith('끄기');
  });

  it('꺼져 있으면 열리지 않고 이유를 보인다', async () => {
    const { button } = setup({ disabled: true, title: '아직 지원하지 않아요' });

    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('title', '아직 지원하지 않아요');
    await userEvent.click(button);

    expect(screen.queryByRole('listbox')).toBeNull();
  });
});
