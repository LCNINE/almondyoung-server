import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { BoxCard } from './panels';

vi.mock('../../app/config', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../app/config')>()),
  filePublicBaseUrl: 'https://file.tenant-2.example',
}));

describe('상자 카드 화주', () => {
  it('위탁 업체 상자면 위탁 배지를, 자사 상자면 아무것도 보이지 않는다', () => {
    const { rerender } = render(
      <BoxCard trackingNo="123412341234" recipient="홍*동" ownerName="업체" />
    );

    expect(screen.getByText('위탁 · 업체')).toBeTruthy();

    rerender(
      <BoxCard trackingNo="123412341234" recipient="홍*동" ownerName={null} />
    );

    expect(screen.queryByText(/위탁/)).toBeNull();
  });
});
