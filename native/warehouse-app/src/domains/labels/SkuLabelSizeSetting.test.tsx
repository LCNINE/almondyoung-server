import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { createMemoryPrefs } from '../../core/data/devicePrefs';
import { SkuLabelSizeSetting } from './SkuLabelSizeSetting';
import { readSkuLabelSize, SKU_LABEL_SIZE_KEY } from './usePrintLabels';

describe('SkuLabelSizeSetting', () => {
  it('고른 라벨 크기를 이 PC 에 저장하고, 재고 조회 라벨 출력도 같은 값을 읽는다', async () => {
    const prefs = createMemoryPrefs();
    render(<SkuLabelSizeSetting prefs={prefs} />);

    expect(screen.getByRole('button', { name: '3×5' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );

    await userEvent.click(screen.getByRole('button', { name: '1×3' }));

    expect(prefs.get(SKU_LABEL_SIZE_KEY)).toBe('30x10');
    expect(readSkuLabelSize(prefs)).toBe('30x10');
    expect(screen.getByRole('button', { name: '1×3' })).toHaveAttribute(
      'aria-pressed',
      'true'
    );
  });
});
