/** @jest-environment jsdom */

import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import { aiPromptsClient } from '@/lib/api/domains/products/ai-prompts.client';
import { AiPromptDialog } from './ai-prompt-dialog';

jest.mock('@/lib/api/domains/products/ai-prompts.client', () => ({
  aiPromptsClient: { remove: jest.fn(), create: jest.fn(), update: jest.fn() },
}));
jest.mock('./ai-prompt-select', () => ({ BUILTIN_PRESET_VALUE: 'builtin' }));

const preset = {
  id: 'p1',
  title: '색소용',
  content: '짧게 써 주세요.',
  ownerName: '담당자',
  isMine: true,
  scope: 'product-description',
  ownerId: 'u1',
  updatedAt: '2026-12-01T00:00:00Z',
};
const PLACEHOLDER = '양식 이름 (예: 색소 상품용)';

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(window, 'confirm').mockImplementation(() => {
    throw new Error('window.confirm must not be used');
  });
  render(
    <AiPromptDialog
      presets={[preset]}
      selectedId="p1"
      onRefresh={jest.fn()}
      onSelect={jest.fn()}
    />
  );
  fireEvent.click(screen.getByText('양식 관리'));
});

afterEach(cleanup);

it('고치던 양식을 두고 옮기려 하면 묻고, 취소하면 그대로 둔다', () => {
  const title = screen.getByPlaceholderText(PLACEHOLDER);
  fireEvent.change(title, { target: { value: '고친 이름' } });
  fireEvent.click(screen.getByText('기본 양식'));
  fireEvent.click(screen.getByText('취소'));

  expect(title).toHaveProperty('value', '고친 이름');

  fireEvent.click(screen.getByText('기본 양식'));
  fireEvent.click(screen.getByText('버리기'));

  expect(title).toHaveProperty('value', '기본 양식');
});

it('물어본 뒤에만 양식을 지운다', async () => {
  fireEvent.click(screen.getByText('삭제'));

  expect(aiPromptsClient.remove).not.toHaveBeenCalled();

  fireEvent.click(screen.getByText('양식 삭제'));

  await waitFor(() =>
    expect(aiPromptsClient.remove).toHaveBeenCalledWith('p1')
  );
});
