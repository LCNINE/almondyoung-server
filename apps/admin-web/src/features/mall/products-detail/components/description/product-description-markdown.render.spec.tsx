/** @jest-environment jsdom */

import { execFileSync as mockExecFileSync } from 'node:child_process';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { createProductImageDirective } from '@packages/product-description';
import { ProductDescriptionLayout } from './product-description-layout';
import { ProductDescriptionPreview } from './product-description-preview';

const mockParseScript = `
import { readFileSync } from 'node:fs';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkDirective from 'remark-directive';
const processor = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
process.stdout.write(JSON.stringify(processor.parse(readFileSync(0, 'utf8'))));
`;

jest.mock('./parse-product-description', () => ({
  parseProductDescription: (markdown: string) =>
    JSON.parse(
      mockExecFileSync(
        process.execPath,
        ['--input-type=module', '-e', mockParseScript],
        {
          cwd: 'apps/admin-web',
          input: markdown,
          encoding: 'utf8',
        }
      )
    ),
}));
jest.mock('./product-description-markdown', () => ({
  ProductDescriptionMarkdown: ({ value }: { value: string }) => (
    <div className="pd-markdown">{value}</div>
  ),
  ProductDescriptionInline: ({ value }: { value: string }) => <>{value}</>,
}));

const photo = (n: number, alt: string) =>
  createProductImageDirective({
    fileId: `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`,
    alt,
  });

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

it('# 제목으로 시작하지 않는 글은 지금 모습 그대로 그린다', () => {
  const { container } = render(
    <ProductDescriptionLayout value={'## 소개\n글'} />
  );

  expect(layoutOf(container)).toBeNull();
  expect(container.querySelector('.pd-markdown')?.textContent).toBe(
    '## 소개\n글'
  );
});

it('미리보기는 지금 모습으로 시작하고 눌러서 바꾼다', () => {
  const { container } = render(
    <ProductDescriptionPreview value={DESCRIPTION} />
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
