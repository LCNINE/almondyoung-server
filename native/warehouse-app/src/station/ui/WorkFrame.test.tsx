import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { WorkFrame } from './WorkFrame';

describe('WorkFrame', () => {
  it('side 가 있으면 오른쪽 열을 둔다', () => {
    render(
      <WorkFrame
        meta="m"
        sentence="s"
        scan="scan"
        list="list"
        side={<p>오른쪽</p>}
        actions={null}
      />
    );

    expect(screen.getByText('오른쪽').parentElement).toHaveAttribute(
      'data-slot',
      'side'
    );
  });

  it('side 가 없으면 오른쪽 열을 만들지 않는다', () => {
    const { container } = render(
      <WorkFrame meta="m" sentence="s" scan="scan" list="list" actions={null} />
    );

    expect(container.querySelector('[data-slot="side"]')).toBeNull();
  });
});
