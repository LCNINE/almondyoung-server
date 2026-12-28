/** @jest-environment jsdom */

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { toInlineMarkdown } from '@packages/product-description';
import {
  LAYOUT_FIXTURES,
  photo,
  PRIMARY_FIXTURES,
  UNCHANGED_FIXTURES,
} from '@packages/product-description/testing/fixtures';
import { parseMarkdown } from '@packages/product-description/testing/parse-markdown';
import {
  comparePreservation,
  toHtml,
} from '@packages/product-description/testing/preservation';
import { ProductDescriptionLayout } from './product-description-layout';
import { ProductDescriptionPreview } from './product-description-preview';

const mockParse = (markdown: string) => parseMarkdown(markdown);
const mockHtml = (markdown: string) => toHtml(parseMarkdown(markdown));
const mockInlineHtml = (markdown: string) =>
  (parseMarkdown(toInlineMarkdown(markdown)).children?.[0].children ?? [])
    .map(toHtml)
    .join('');

jest.mock('./parse-product-description', () => ({
  parseProductDescription: (markdown: string) => mockParse(markdown),
}));
jest.mock('./product-description-markdown', () => ({
  ProductDescriptionMarkdown: ({ value }: { value: string }) => (
    <div
      className="pd-markdown"
      dangerouslySetInnerHTML={{ __html: mockHtml(value) }}
    />
  ),
  ProductDescriptionInline: ({ value }: { value: string }) => (
    <span dangerouslySetInnerHTML={{ __html: mockInlineHtml(value) }} />
  ),
}));
jest.mock('./product-description-image', () => ({
  ProductDescriptionImage: ({ fileId }: { fileId: string }) => (
    <img src={fileId} alt="" />
  ),
}));

const DESCRIPTION = [
  '# 솔모 없이 **한 올씩**',
  '> 브러쉬예요',
  '',
  photo(1, '대표'),
  '',
  '### 헤드',
  '결을 정돈해요.',
  '',
  '## 색상',
  photo(2, '핑크'),
  photo(3, ''),
  photo(4, '블랙'),
  '',
  '## 사용 시 주의사항',
  '- 눈에 닿지 않게 써 주세요.',
  '',
  '## 자주 묻는 질문',
  '**Q. 구부려도 되나요?**',
  'A. 네, 돼요.',
].join('\n');

const INFO = { brand: '', productInfo: {} };
const PRIMARY = '018f70fb-8a0f-7d44-9f1b-4d6f563a0009';
const FIRST = '018f70fb-8a0f-7d44-9f1b-4d6f563a0001';

const LEGACY_HTML: Record<string, string> = {
  '제목 없이 시작하는 글':
    '<div class="pd-markdown"><p>안녕하세요.</p><h2>소개</h2><ul><li><p>하나</p></li><li><p>둘</p></li></ul><h2>사용 시 주의사항</h2><ul><li><p>셋</p></li></ul></div>',
  '표와 해시태그':
    '<div class="pd-markdown"><h2>규격</h2><table><tbody><tr><td>가</td><td>나</td></tr><tr><td>다</td><td>라</td></tr></tbody></table><p><a href="https://a.example">링크</a> &lt;b&gt;굵게&lt;/b&gt;</p><p>#가 #나 #다</p></div>',
  '사진과 질문과 깨진 사진':
    '<div class="pd-markdown"><img src="018f70fb-8a0f-7d44-9f1b-4d6f563a0001"><p><strong>Q. 되나요?</strong>\nA. 네.</p><img src="x"><h1>뒤에 오는 제목</h1></div>',
  '밑줄로 쓴 제목':
    '<div class="pd-markdown"><h1>제목이에요</h1><h2>소개</h2><p>글이에요.</p><h3>특징</h3><ul><li><p>하나</p></li></ul></div>',
  '밑줄로 쓴 해시태그 제목':
    '<div class="pd-markdown"><h1>#제목이에요</h1><h2>소개</h2><p>글이에요.</p></div>',
};

const layoutOf = (container: HTMLElement) =>
  container.querySelector('.pd-layout');

afterEach(cleanup);

it('접은 구역의 글이 처음 그린 HTML 에 들어 있다', () => {
  const { container } = render(
    <ProductDescriptionLayout value={DESCRIPTION} />
  );
  const html = container.innerHTML;

  expect(html).toContain('눈에 닿지 않게 써 주세요.');
  expect(html).toContain('A. 네, 돼요.');
  expect(html).not.toMatch(/<details[^>]* open/);
});

it('제목 단계를 지키고 질문은 구역 안에서 한 번 더 접는다', () => {
  const { container } = render(
    <ProductDescriptionLayout value={DESCRIPTION} />
  );

  expect(container.querySelector('h1')?.textContent).toBe('솔모 없이 한 올씩');
  expect(container.querySelector('h3')?.textContent).toBe('헤드');
  expect(
    [...container.querySelectorAll('.pd-fold > summary h2')].map(
      (heading) => heading.textContent
    )
  ).toEqual(['사용 시 주의사항', '자주 묻는 질문']);
  expect(
    container.querySelector('.pd-fold .pd-question > summary')?.textContent
  ).toBe('Q. 구부려도 되나요?');
});

it('사진 모음은 alt 가 있을 때만 이름을 보여 준다', () => {
  const { container } = render(
    <ProductDescriptionLayout value={DESCRIPTION} />
  );
  const gallery = container.querySelector('.pd-gallery');

  expect(gallery?.querySelectorAll('img')).toHaveLength(3);
  expect(
    [...(gallery?.querySelectorAll('figcaption') ?? [])].map(
      (label) => label.textContent
    )
  ).toEqual(['핑크', '블랙']);
});

it.each(UNCHANGED_FIXTURES)(
  '$name: 지금 모습 그대로 그린다',
  ({ name, markdown }) => {
    const { container } = render(<ProductDescriptionLayout value={markdown} />);

    expect(container.innerHTML).toBe(LEGACY_HTML[name]);
  }
);

it.each(LAYOUT_FIXTURES)(
  '$name: 접은 구역만 아래로 가고 글, 링크, 사진, 강조가 그대로 남는다',
  ({ markdown }) => {
    const { container } = render(<ProductDescriptionLayout value={markdown} />);
    const { expected, actual } = comparePreservation(
      mockHtml(markdown),
      container.innerHTML
    );

    expect(layoutOf(container)).not.toBeNull();
    expect(actual).toEqual(expected);
  }
);

it('미리보기는 지금 모습으로 시작하고 눌러서 바꾼다', () => {
  const { container } = render(
    <ProductDescriptionPreview
      value={DESCRIPTION}
      primaryImageFileId={null}
      info={INFO}
    />
  );
  const photoButton = screen.getByRole('button', { name: '사진 중심' });
  const currentButton = screen.getByRole('button', { name: '지금' });

  expect(currentButton.getAttribute('aria-pressed')).toBe('true');
  expect(layoutOf(container)).toBeNull();

  fireEvent.click(photoButton);

  expect(photoButton.getAttribute('aria-pressed')).toBe('true');
  expect(layoutOf(container)).not.toBeNull();

  fireEvent.click(currentButton);

  expect(layoutOf(container)).toBeNull();
});

it.each([...LAYOUT_FIXTURES, ...UNCHANGED_FIXTURES])(
  '$name: 대표 사진을 한 번 더하고 글의 내용과 순서는 바꾸지 않는다',
  ({ markdown }) => {
    const { container } = render(
      <ProductDescriptionLayout value={markdown} primaryImageFileId={PRIMARY} />
    );
    const { expected, actual } = comparePreservation(
      mockHtml(markdown),
      container.innerHTML
    );

    expect(
      container.querySelectorAll(`.pd-photo img[src="${PRIMARY}"]`)
    ).toHaveLength(1);
    expect(actual.filter((token) => token !== `img ${PRIMARY}`)).toEqual(
      expected
    );
  }
);

it.each(PRIMARY_FIXTURES)('$name', ({ markdown, shown }) => {
  const { container } = render(
    <ProductDescriptionLayout value={markdown} primaryImageFileId={FIRST} />
  );
  const drawn = [...container.querySelectorAll('img')].filter((image) =>
    /^(https:.*)?018f70fb-8a0f-7d44-9f1b-4d6f563a0001/.test(
      image.getAttribute('src') ?? ''
    )
  );

  expect(drawn).toHaveLength(shown);

  for (const text of markdown.match(/소개( 하나| 둘)?|사진 옆 글|끝/g) ?? []) {
    expect(container.textContent).toContain(text);
  }
});

it('글이 대표 사진으로 시작하면 그 사진을 되풀이하지 않는다', () => {
  const { container } = render(
    <ProductDescriptionLayout value={DESCRIPTION} primaryImageFileId={FIRST} />
  );

  expect(container.querySelectorAll(`img[src="${FIRST}"]`)).toHaveLength(1);
  expect(container.querySelector('.pd-hero img')?.getAttribute('src')).toBe(
    FIRST
  );
});

it('사진 중심 미리보기는 대표 사진과 접어 둔 상품정보를 함께 보여 준다', () => {
  const { container } = render(
    <ProductDescriptionPreview
      value={DESCRIPTION}
      primaryImageFileId={PRIMARY}
      info={{ brand: '아몬드', productInfo: { origin: '대한민국' } }}
    />
  );

  fireEvent.click(screen.getByRole('button', { name: '사진 중심' }));

  const info = screen.getByText('상품정보').closest('details');

  expect(info?.open).toBe(false);
  expect(info?.textContent).toContain('원산지대한민국');
  expect(info?.textContent).toContain('브랜드아몬드');
  expect(container.querySelector('.pd-hero img')?.getAttribute('src')).toBe(
    PRIMARY
  );
});
