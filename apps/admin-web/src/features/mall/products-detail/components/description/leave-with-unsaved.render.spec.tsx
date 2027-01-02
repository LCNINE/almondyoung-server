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
let mockReason: string | null = null;
let mockCanDraft = false;

jest.mock('next/navigation', () => ({
  useRouter: () => ({ push: jest.fn(), replace: jest.fn() }),
}));
jest.mock('@/hooks/use-permission', () => ({
  usePermissionCheck: () => ({
    canRun: () => mockReason === null,
    can: () => mockCanDraft,
    blockedReason: () => mockReason,
  }),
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
      descriptionLayout: null,
      brand: null,
      productInfo: null,
      images: [],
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
  mockReason = null;
  mockCanDraft = false;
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

describe('쓰는 동안 저장할 수 없게 되면', () => {
  const REASON = '상품을 고칠 권한이 없어요.';
  const field = () =>
    screen.getByPlaceholderText('Markdown으로 상품 상세설명을 작성하세요.');

  it('쓴 글을 둔 채 저장만 막고 이유를 보여 준다', () => {
    const { rerender } = render(screenOf());
    write('고친 설명');
    mockReason = REASON;
    rerender(screenOf());

    expect(field()).toHaveProperty('value', '고친 설명');
    expect(screen.getByText('저장').closest('button')).toHaveProperty(
      'disabled',
      true
    );
    expect(screen.getByRole('alert').textContent).toContain(REASON);
    expect(isTabHeld()).toBe(true);

    mockReason = null;
    rerender(screenOf());
    fireEvent.click(screen.getByText('저장'));

    expect(mockMutate).toHaveBeenCalledTimes(1);
  });

  it('닫으면 다시 열 수 없다', () => {
    const { rerender } = render(screenOf());
    write('고친 설명');
    mockReason = REASON;
    rerender(screenOf());
    fireEvent.keyDown(screen.getByRole('dialog'), { key: 'Escape' });
    fireEvent.click(screen.getByText('편집 닫기'));

    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('편집')).toBeNull();
  });

  it('쓰던 양식도 그대로 둔다', () => {
    mockCanDraft = true;
    const { rerender } = render(screenOf());
    fireEvent.click(screen.getByText('편집'));
    fireEvent.click(screen.getByText('양식 관리'));
    fireEvent.click(screen.getByText('추가'));
    fireEvent.change(
      screen.getByPlaceholderText('양식 이름 (예: 색소 상품용)'),
      {
        target: { value: '새 양식' },
      }
    );
    mockCanDraft = false;
    rerender(screenOf());

    expect(screen.getByDisplayValue('새 양식')).toBeTruthy();
  });
});
