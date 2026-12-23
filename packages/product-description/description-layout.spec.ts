import { execFileSync } from 'node:child_process';
import { join } from 'node:path';
import {
  type DescriptionBlock,
  type DescriptionNode,
  toDescriptionBlocks,
  toInlineMarkdown,
} from './description-layout';
import { createProductImageDirective } from './directive';

const PARSE_SCRIPT = `
import { readFileSync } from 'node:fs';
import { unified } from 'unified';
import remarkParse from 'remark-parse';
import remarkGfm from 'remark-gfm';
import remarkDirective from 'remark-directive';
const processor = unified().use(remarkParse).use(remarkGfm).use(remarkDirective);
process.stdout.write(JSON.stringify(processor.parse(readFileSync(0, 'utf8'))));
`;

function parse(markdown: string): DescriptionNode {
  const output = execFileSync(process.execPath, ['--input-type=module', '-e', PARSE_SCRIPT], {
    cwd: join(__dirname, '../../apps/admin-web'),
    input: markdown,
    encoding: 'utf8',
  });

  return JSON.parse(output);
}

const layout = (...lines: string[]) => toDescriptionBlocks(lines.join('\n'), parse);
const kinds = (blocks: DescriptionBlock[]) => blocks.map((block) => block.kind);

const image = (n: number, alt = `사진 ${n}`) => ({ fileId: `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`, alt });
const photo = (n: number, alt?: string) => createProductImageDirective(image(n, alt));

const TITLE = '# 브러쉬';
const HERO = { kind: 'hero', title: '브러쉬', emphasis: null, hook: null, image: null };

const DEFAULT_DRAFT = `# 솔모 없이, **결을 한 올씩**

> 엉킨 가닥을 정리하는 브러쉬

${photo(1)}

## 이런 분께 추천해요
- 재시술이 잦았던 분
- **작업**이 오래 걸리던 분

## 제품 특징
### 솔모 없는 **헤드**
원하는 부분의 결을 정돈해요. [자세히](https://example.com/a)

*헤드 소재: 스테인리스*

${photo(2)}

### 한 손에 잡히는 9.8cm
잡기 좋은 길이예요.

## 사용 방법
1. 가볍게 대 주세요.
2. 천천히 빗어 주세요.

## 사용 시 주의사항
- 눈에 닿지 않게 써 주세요.

## 자주 묻는 질문
**Q. 구부려도 되나요?**
A. 네, 돼요.

**Q. 몇 개인가요?**
A. 50개예요.

#브러쉬 #속눈썹 #펌
`;

const HAND_WRITTEN = `안녕하세요. 직접 쓴 글이에요.

## 소개
- 하나
- 둘

![사진](https://example.com/a.png)

### 작은 제목
본문이에요.
`;

const TABLE_AND_LINKS = `# 색소 1 # 2

첫 문단 [링크](https://example.com) 와 \`코드\`

## 규격
| 항목 | 값 |
| --- | --- |
| 용량 | 10ml |

## 함께 써요
- [글루](https://example.com/b)
- 핀셋
  - 곡선

${photo(3)}

> 인용이에요

### 표가 있는 특징
| 가 | 나 |
| --- | --- |
| 다 | 라 |

### 4. 사이 사진
앞글

${photo(4)}

뒷글

${photo(5)}

## 순서
3. 셋째
4. 넷째

${photo(6)}

# 두 번째 큰 제목
<b>태그</b> 와 ~~지운 글~~

## 빈 구역

## 질문
머리말

**Q. 같은 줄** - 답
**Q. 하나?**

- 네
- 그래요

**Q. 둘?**
2. 둘째 답
`;

describe('toDescriptionBlocks', () => {
  describe('마크다운과 보이는 모습', () => {
    it('맨 위 제목, 한 줄 소개, 바로 뒤 사진은 hero 가 된다', () => {
      expect(layout('# 솔모 없이', '> 브러쉬예요', '', photo(1))).toEqual([
        { kind: 'hero', title: '솔모 없이', emphasis: null, hook: '브러쉬예요', image: image(1) },
      ]);
    });

    it('5개 이하 목록은 points 가 된다', () => {
      expect(layout(TITLE, '## 좋은 점', '- **솔모가 없어요** 빠질 걱정이 없어요', '- 각도를 **바꿔요**')).toEqual([
        HERO,
        {
          kind: 'points',
          heading: '좋은 점',
          items: [
            { title: '솔모가 없어요', text: '빠질 걱정이 없어요' },
            { title: '각도를 **바꿔요**', text: '' },
          ],
        },
      ]);
    });

    it('굵은 글자에 말이 이어지면 나누지 않고, 쌍점은 제목에 남긴다', () => {
      const [, points] = layout(
        TITLE,
        '## 좋은 점',
        '- **빠른 건조**로 편해요',
        '- **소재**: 스테인리스',
        '- 여러',
        '  줄',
      );

      expect(points).toMatchObject({
        items: [
          { title: '**빠른 건조**로 편해요', text: '' },
          { title: '**소재**:', text: '스테인리스' },
          { title: '여러\n  줄', text: '' },
        ],
      });
    });

    it('들여쓴 목록은 들여쓴 그대로 담는다', () => {
      expect(layout(TITLE, '### 헤드', '  - 가', '  - 나')[1]).toMatchObject({ body: ['  - 가\n  - 나'] });
      expect(layout(TITLE, '## 질문', '**Q. 하나?**', '', '  - 가', '  - 나')[1]).toMatchObject({
        questions: [{ question: 'Q. 하나?', answer: '  - 가\n  - 나' }],
      });
    });

    it('### 하나가 feature 하나가 된다', () => {
      expect(layout(TITLE, '## 특징', '### 헤드', '설명이에요.', '', photo(1), '### 길이', '짧아요.')).toEqual([
        HERO,
        { kind: 'section', heading: '특징', markdown: '' },
        { kind: 'feature', title: '헤드', emphasis: null, body: ['설명이에요.'], evidence: null, images: [image(1)] },
        { kind: 'feature', title: '길이', emphasis: null, body: ['짧아요.'], evidence: null, images: [] },
      ]);
    });

    it('제목 끝의 굵은 글자는 emphasis 가 되고, 가운데 있으면 제목에 남는다', () => {
      const [hero, feature, middle] = layout('# 솔모 없이, **한 올씩**', '### 잡히는 **9.8cm**', '### **한** 손');

      expect(hero).toMatchObject({ title: '솔모 없이,', emphasis: '한 올씩' });
      expect(feature).toMatchObject({ title: '잡히는', emphasis: '9.8cm' });
      expect(middle).toMatchObject({ title: '**한** 손', emphasis: null });
    });

    it('설명 끝의 기울임만 있는 줄은 evidence 가 된다', () => {
      const [, last] = layout(TITLE, '### 헤드', '설명', '', '*소재: 스테인리스*');
      const [, first] = layout(TITLE, '### 헤드', '*먼저*', '', '설명');

      expect(last).toMatchObject({ body: ['설명'], evidence: '소재: 스테인리스' });
      expect(first).toMatchObject({ body: ['*먼저*', '설명'], evidence: null });
    });

    it('사진이 있는 번호 목록은 접지 않고 steps 가 된다', () => {
      expect(layout(TITLE, '## 사용 방법', '1. 대요.', '2. [빗어요](https://a.b).', '', photo(1))).toEqual([
        HERO,
        {
          kind: 'steps',
          heading: '사용 방법',
          steps: ['대요.', '[빗어요](https://a.b).'],
          images: [image(1)],
        },
      ]);
    });

    it('사진 3장이 이어지면 gallery 가 되고 2장은 그대로 둔다', () => {
      expect(layout(TITLE, '## 색상', photo(1), photo(2), photo(3), '', '끝', '', photo(4), photo(5))).toEqual([
        HERO,
        { kind: 'plain', markdown: '## 색상' },
        { kind: 'gallery', images: [image(1), image(2), image(3)] },
        { kind: 'plain', markdown: `끝\n\n${photo(4)}\n${photo(5)}` },
      ]);
    });

    it('**Q. 문단은 접는 질문이 된다', () => {
      expect(
        layout(
          TITLE,
          '## 질문',
          '머리말',
          '',
          '**Q. 되나요?**',
          'A. 네.',
          '',
          '더 있어요.',
          '',
          '**Q. 몇 개?**  ',
          'A. 50개',
        ),
      ).toEqual([
        HERO,
        {
          kind: 'folded',
          heading: '질문',
          markdown: '머리말',
          questions: [
            { question: 'Q. 되나요?', answer: 'A. 네.\n\n더 있어요.' },
            { question: 'Q. 몇 개?', answer: 'A. 50개' },
          ],
        },
      ]);
    });

    it('사진이 없는 구역은 원래 순서로 맨 아래에 접는다', () => {
      const blocks = layout(TITLE, '## 가', '글 가', '## 나', '글', '', photo(1), '## 다', '글 다');

      expect(kinds(blocks)).toEqual(['hero', 'plain', 'folded', 'folded']);
      expect(blocks.slice(2)).toEqual([
        { kind: 'folded', heading: '가', markdown: '글 가', questions: [] },
        { kind: 'folded', heading: '다', markdown: '글 다', questions: [] },
      ]);
    });
  });

  describe('겹칠 때의 순서', () => {
    it('주의사항은 목록이 짧거나 사진, ### 가 있어도 접는다', () => {
      expect(kinds(layout(TITLE, '## 사용 시 주의사항', '- 하나'))).toEqual(['hero', 'folded']);
      expect(kinds(layout(TITLE, '## 사용 시 주의사항', '### 보관', '글', '', photo(1)))).toEqual(['hero', 'folded']);
    });

    it('질문 구역에 사진이 있으면 제자리에 그린다', () => {
      expect(kinds(layout(TITLE, '## 질문', '**Q. 되나요?**', 'A. 네.', '', photo(1)))).toEqual(['hero', 'plain']);
    });

    it('## 와 첫 ### 사이의 글은 구역 제목과 함께 둔다', () => {
      expect(layout(TITLE, '## 특징', '먼저 읽는 글', '### 헤드', '설명')[1]).toEqual({
        kind: 'section',
        heading: '특징',
        markdown: '먼저 읽는 글',
      });
    });

    it('사진이 없는 번호 목록은 접는다', () => {
      expect(layout(TITLE, '## 사용 방법', '1. 대요.', '2. 빗어요.')[1]).toEqual({
        kind: 'folded',
        heading: '사용 방법',
        markdown: '1. 대요.\n2. 빗어요.',
        questions: [],
      });
    });

    it('목록이 6개거나 다른 글이 있으면 points 가 아니다', () => {
      const six = Array.from({ length: 6 }, (_, i) => `- ${i}`);

      expect(kinds(layout(TITLE, '## 목록', ...six))).toEqual(['hero', 'folded']);
      expect(kinds(layout(TITLE, '## 목록', '- 하나', '', '글'))).toEqual(['hero', 'folded']);
    });

    it.each([
      ['표', '| 가 |\n| --- |\n| 나 |'],
      ['인용', '> 인용'],
      ['코드', '```\n코드\n```'],
      ['겹친 목록', '- 가\n  - 나'],
      ['잘못된 사진', '::product-image{fileId="x"}'],
      ['글 사이의 사진', `앞\n\n${photo(1)}\n\n뒤\n\n${photo(2)}`],
    ])('feature 가 담지 못하는 %s 는 제자리에 그대로 둔다', (_, body) => {
      expect(layout(TITLE, '### 헤드', body, '', '### 길이', '글').slice(1)).toEqual([
        { kind: 'plain', markdown: `### 헤드\n${body}` },
        { kind: 'feature', title: '길이', emphasis: null, body: ['글'], evidence: null, images: [] },
      ]);
    });

    it('1부터 세지 않거나 다른 글이 섞인 번호 목록은 제자리에 그대로 둔다', () => {
      expect(kinds(layout(TITLE, '## 순서', '3. 셋', '', photo(1)))).toEqual(['hero', 'plain']);
      expect(kinds(layout(TITLE, '## 순서', '1. 하나', '', '글', '', photo(1)))).toEqual(['hero', 'plain']);
    });

    it('할 일 목록과 겹친 목록은 points 로 바꾸지 않는다', () => {
      expect(kinds(layout(TITLE, '## 목록', '- [ ] 하나'))).toEqual(['hero', 'folded']);
      expect(kinds(layout(TITLE, '## 목록', '- 하나', '  - 둘'))).toEqual(['hero', 'folded']);
    });

    it('해시태그 줄은 접은 구역에 넣지 않고 맨 끝에 둔다', () => {
      expect(layout(TITLE, '## 가', '글', '', '#가 #나 #다').slice(1)).toEqual([
        { kind: 'folded', heading: '가', markdown: '글', questions: [] },
        { kind: 'plain', markdown: '#가 #나 #다' },
      ]);
      expect(kinds(layout(TITLE, '## 가', '#가 #나 #다', '', '글'))).toEqual(['hero', 'plain']);
    });
  });

  describe('그대로 그리는 글', () => {
    it.each([
      ['# 제목으로 시작하지 않는 글', HAND_WRITTEN],
      ['참조 링크가 있는 글', '# 제목\n\n[링크][a]\n\n## 가\n글\n\n[a]: https://example.com'],
      ['각주가 있는 글', '# 제목\n\n글[^1]\n\n[^1]: 각주'],
      ['빈 글', ''],
    ])('%s', (_, markdown) => {
      expect(toDescriptionBlocks(markdown, parse)).toEqual([{ kind: 'plain', markdown }]);
    });

    it('여러 줄 인용은 소개로 쓰지 않고 그대로 둔다', () => {
      expect(layout(TITLE, '> 하나', '> 둘')).toEqual([HERO, { kind: 'plain', markdown: '> 하나\n> 둘' }]);
    });
  });

  it.each([
    ['AI 초안', DEFAULT_DRAFT],
    ['직접 쓴 글', HAND_WRITTEN],
    ['표와 링크가 있는 글', TABLE_AND_LINKS],
    ['줄 끝이 CRLF 인 글', DEFAULT_DRAFT.replace(/\n/g, '\r\n')],
    ['BOM 으로 시작하는 글', `\uFEFF${DEFAULT_DRAFT}`],
  ])('%s 의 글자는 하나도 빠지거나 겹치지 않는다', (_, markdown) => {
    const blocks = toDescriptionBlocks(markdown, parse);

    expect(blocks.flatMap((block) => wordsOf(blockMarkdown(block))).sort()).toEqual(wordsOf(markdown).sort());
  });

  it('AI 초안의 구역 순서', () => {
    expect(kinds(toDescriptionBlocks(DEFAULT_DRAFT, parse))).toEqual([
      'hero',
      'points',
      'section',
      'feature',
      'feature',
      'folded',
      'folded',
      'folded',
      'plain',
    ]);
  });
});

describe('toInlineMarkdown', () => {
  it.each(['- 답', '1. 준비', '# 글', '점수 #', '**말**이에요', '> 말', '```', '| 가', '#태그'])(
    '%s 를 문단 안의 글로 읽는다',
    (text) => {
      const root = parse(toInlineMarkdown(text));

      expect(root.children).toHaveLength(1);
      expect(root.children?.[0].type).toBe('heading');
      expect(textOf(root)).toBe(text.replace(/\*\*/g, ''));
    },
  );

  it('여러 줄 글은 그대로 둔다', () => {
    expect(toInlineMarkdown('가\n나')).toBe('가\n나');
  });
});

function textOf(node: DescriptionNode): string {
  if (node.type === 'leafDirective') return `${node.attributes?.fileId} ${node.attributes?.alt}`;
  if (node.children)
    return node.children.map(textOf).join(node.type === 'heading' || node.type === 'paragraph' ? '' : '\n');

  return node.value ?? '';
}

function wordsOf(markdown: string): string[] {
  return textOf(parse(markdown)).split(/\s+/).filter(Boolean);
}

function blockMarkdown(block: DescriptionBlock): string {
  const inline = (...texts: (string | null)[]) => texts.map((text) => toInlineMarkdown(text ?? ''));
  const photos = (images: { fileId: string; alt: string }[]) => images.map(createProductImageDirective);

  switch (block.kind) {
    case 'hero':
      return [...inline(block.title, block.emphasis, block.hook), ...photos(block.image ? [block.image] : [])].join(
        '\n\n',
      );
    case 'section':
      return [...inline(block.heading), block.markdown].join('\n\n');
    case 'points':
      return [...inline(block.heading), ...block.items.flatMap((item) => inline(item.title, item.text))].join('\n\n');
    case 'feature':
      return [...inline(block.title, block.emphasis, block.evidence), ...block.body, ...photos(block.images)].join(
        '\n\n',
      );
    case 'steps':
      return [...inline(block.heading), ...block.steps, ...photos(block.images)].join('\n\n');
    case 'gallery':
      return photos(block.images).join('\n');
    case 'folded':
      return [
        ...inline(block.heading),
        block.markdown,
        ...block.questions.flatMap(({ question, answer }) => [...inline(question), answer]),
      ].join('\n\n');
    case 'plain':
      return block.markdown;
  }
}
