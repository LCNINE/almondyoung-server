import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { WorkSteps } from './WorkSteps';

const STEPS = [
  { title: '꺼낼 선반' },
  { title: '상품과 수량' },
  { title: '받을 선반' },
];

describe('WorkSteps', () => {
  it('지금 단계에만 aria-current 를 단다', () => {
    render(
      <WorkSteps steps={STEPS} current={1} instruction="옮길 상품을 고르세요" />
    );

    const items = screen.getAllByRole('listitem');
    expect(items[0]).not.toHaveAttribute('aria-current');
    expect(items[1]).toHaveAttribute('aria-current', 'step');
    expect(items[2]).not.toHaveAttribute('aria-current');
  });

  it('끝난 단계는 완료로 읽히고 지시문은 제목으로 보인다', () => {
    render(
      <WorkSteps
        steps={[{ title: '꺼낼 선반', value: 'A-01' }, ...STEPS.slice(1)]}
        current={1}
        instruction="옮길 상품을 고르세요"
        hint="많으면 수량을 직접 입력해요"
      />
    );

    expect(screen.getAllByRole('listitem')[0]).toHaveAccessibleName(
      /꺼낼 선반 완료 A-01/
    );
    expect(screen.getByText('A-01')).toBeInTheDocument();
    expect(
      screen.getByRole('heading', { name: '옮길 상품을 고르세요' })
    ).toBeInTheDocument();
    expect(screen.getByText('많으면 수량을 직접 입력해요')).toBeInTheDocument();
  });
});
