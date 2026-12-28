/** @jest-environment jsdom */

import {
  act,
  cleanup,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { guardedNavigate } from '@/lib/navigation-guard';
import { ProductDetailDescription } from '.';

const mockMutate = jest.fn();
let mockDescription = '설명';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({ canRun: () => true, can: () => false }),
}));
jest.mock('@/lib/hooks/use-in-viewport', () => ({
  useInViewport: () => true,
}));
jest.mock('@/lib/services/products/mutations', () => ({
  useUpdateMasterVersion: () => ({ mutate: mockMutate, isPending: false }),
}));
jest.mock('@/lib/services/products/use-product-detail', () => ({
  useProductDetailSuspense: () => ({
    data: {
      source: 'version',
      status: 'draft',
      versionId: 'ver-1',
      name: '젤',
      description: mockDescription,
      descriptionHtml: null,
      brand: null,
      productInfo: null,
    },
  }),
}));
jest.mock('./use-ai-prompt-presets', () => ({
  SELECTED_PRESET_STORAGE_KEY: 'preset',
  useAiPromptPresets: () => ({
    presets: [],
    isLoaded: true,
    refresh: jest.fn(),
  }),
}));
jest.mock('./markdown-image-upload-button', () => ({
  MarkdownImageUploadButton: () => null,
}));
jest.mock('./product-description-preview', () => ({
  ProductDescriptionPreview: () => null,
}));
jest.mock('./product-description-markdown', () => ({
  ProductDescriptionMarkdown: () => null,
}));

const TITLE = '아직 저장하지 못한 내용이 있어요';
const go = jest.fn();
const screenOf = () => (
  <ProductDetailDescription masterId="m-1" versionId="ver-1" />
);

function isTabHeld(): boolean {
  const event = new Event('beforeunload', { cancelable: true });
  window.dispatchEvent(event);

  return event.defaultPrevented;
}

function write(value: string) {
  fireEvent.click(screen.getByText('편집'));
  fireEvent.change(
    screen.getByPlaceholderText('Markdown으로 상품 상세설명을 작성하세요.'),
    { target: { value } }
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockDescription = '설명';
  window.history.replaceState(null, '');
});

afterEach(cleanup);

it('저장하지 않은 상세설명이 있으면 화면을 떠나기 전에 묻는다', () => {
  render(screenOf());
  act(() => guardedNavigate(go));
  expect(go).toHaveBeenCalledTimes(1);

  write('AI 가 쓴 설명');

  expect(isTabHeld()).toBe(true);

  act(() => guardedNavigate(go));

  expect(screen.getByText(TITLE)).toBeTruthy();
  expect(go).toHaveBeenCalledTimes(1);

  fireEvent.click(screen.getByText('나가기'));

  expect(go).toHaveBeenCalledTimes(2);
});

it('저장이 끝나야 묻지 않는다', () => {
  const { rerender } = render(screenOf());
  write('고친 설명');
  fireEvent.click(screen.getByText('저장'));

  expect(mockMutate).toHaveBeenCalled();
  expect(isTabHeld()).toBe(true);

  mockDescription = '고친 설명';
  rerender(screenOf());

  expect(isTabHeld()).toBe(false);
});

it('편집을 닫아 버린 글은 더 묻지 않는다', () => {
  render(screenOf());
  write('고친 설명');
  fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
  fireEvent.click(screen.getByText('편집 닫기'));

  expect(isTabHeld()).toBe(false);
});
