import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { NumberKeypad } from './NumberKeypad';

describe('NumberKeypad', () => {
  it('숫자·지우기·확인을 각각 알린다', async () => {
    const onDigit = vi.fn();
    const onClear = vi.fn();
    const onDone = vi.fn();
    render(
      <NumberKeypad onDigit={onDigit} onClear={onClear} onDone={onDone} />
    );

    await userEvent.click(screen.getByRole('button', { name: '1' }));
    await userEvent.click(screen.getByRole('button', { name: '0' }));
    await userEvent.click(screen.getByRole('button', { name: '지우기' }));
    await userEvent.click(screen.getByRole('button', { name: '확인' }));

    expect(onDigit.mock.calls).toEqual([[1], [0]]);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onDone).toHaveBeenCalledTimes(1);
  });
});
