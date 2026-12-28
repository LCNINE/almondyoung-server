/** @jest-environment jsdom */

import { cleanup, render, screen } from '@testing-library/react';
import { ProductInfoFields } from './product-info-fields';

afterEach(cleanup);

it('저장된 사용방법을 줄바꿈까지 보여 준다', () => {
  render(
    <ProductInfoFields
      value={{ brand: '', productInfo: { usage: '① 바른다\n② 말린다' } }}
      onChange={jest.fn()}
      aiFilled={['usage']}
    />
  );
  const field = screen.getByLabelText(/사용방법/);

  expect(field.tagName).toBe('TEXTAREA');
  expect(field).toHaveProperty('value', '① 바른다\n② 말린다');
});
