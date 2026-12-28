import { type DescriptionBlock, toDescriptionBlocks, toInlineMarkdown } from './description-layout';
import { parseMarkdown as parse } from './testing/parse-markdown';
import { comparePreservation, toHtml } from './testing/preservation';
import { LAYOUT_FIXTURES, photo, PRIMARY_FIXTURES, UNCHANGED_FIXTURES } from './testing/fixtures';

const layout = (...lines: string[]) => toDescriptionBlocks(lines.join('\n'), parse);
const kinds = (blocks: DescriptionBlock[]) => blocks.map((block) => block.kind);

const image = (n: number) => ({ fileId: `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`, alt: `사진 ${n}` });
const text = (markdown: string) => ({ kind: 'text', markdown });
const photos = (...numbers: number[]) => ({ kind: 'photos', images: numbers.map(image) });

const TITLE = '# 브러쉬';
const HERO = { kind: 'hero', title: '브러쉬', emphasis: null, hook: null, image: null };

describe('comparePreservation', () => {
  const original = '<h1>제목</h1><p>앞</p><h2>가</h2><p>글 가</p><h2>나</h2><p>글 나</p><p>#하나 #둘 #셋</p>';
  const title = '<h1>제목</h1><p>앞</p>';
  const first = '<details><summary><h2>가</h2></summary><p>글 가</p></details>';
  const second = '<details><summary><h2>나</h2></summary><p>글 나</p></details>';
  const hashtags = '<p>#하나 #둘 #셋</p>';

  it('접은 구역이 해시태그 앞, 맨 아래에 있으면 같다', () => {
    const { expected, actual } = comparePreservation(original, title + first + second + hashtags);

    expect(actual).toEqual(expected);
  });

  it.each([
    ['접은 구역이 맨 위', first + title + second + hashtags],
    ['접은 구역끼리 바뀜', title + second + first + hashtags],
    ['해시태그가 접은 구역 앞', title + hashtags + first + second],
    ['접지 않은 구역이 접은 구역 뒤', `${title}${first}<h2>나</h2><p>글 나</p>${hashtags}`],
    ['글이 사라짐', `${title}${first}<details><h2>나</h2></details>${hashtags}`],
  ])('순서나 글이 다르면 다르다: %s', (_, html) => {
    const { expected, actual } = comparePreservation(original, html);

    expect(actual).not.toEqual(expected);
  });

  it('마지막 문단의 # 글자가 접은 구역 뒤로 가면 다르다', () => {
    const markdown = '# T\n## A\none\n## B\n### color\ntwo #42';
    const html = toHtml(parse(markdown));
    const kept = '<h1>T</h1><h2>B</h2><h3>color</h3>';
    const fold = '<details><h2>A</h2>one</details>';
    const right = comparePreservation(html, `${kept}<p>two #42</p>${fold}`);
    const wrong = comparePreservation(html, `${kept}<p>two</p>${fold}<p>#42</p>`);

    expect(right.actual).toEqual(right.expected);
    expect(wrong.actual).not.toEqual(wrong.expected);
  });

  it('해시태그 줄이 제 구역에 그대로 있으면 같고, 접은 구역 안에 있으면 다르다', () => {
    const inPlace = comparePreservation(original, `${title}<h2>나</h2><p>글 나</p>${hashtags}${first}`);
    const inFold = comparePreservation(
      original,
      `${title}${first}<details><summary><h2>나</h2></summary><p>글 나</p>${hashtags}</details>`,
    );

    expect(inPlace.actual).toEqual(inPlace.expected);
    expect(inFold.actual).not.toEqual(inFold.expected);
  });

  it('작은따옴표가 있는 해시태그 줄도 마지막 해시태그 줄로 본다', () => {
    const badges = '<div class="not-prose mt-6"><span>#men&#x27;s</span><span>#b</span><span>#c</span></div>';
    const { expected, actual } = comparePreservation(
      `<h1>제목</h1><h2>가</h2><p>글 가</p>${badges}`,
      `<h1>제목</h1>${first}${badges}`,
    );

    expect(actual).toEqual(expected);
    expect(actual).toContain('#men&#x27;s');
  });

  it('전각 공백이 사라지면 다르다', () => {
    const { expected, actual } = comparePreservation('<p>\u3000글</p>', '<p>글</p>');

    expect(actual).not.toEqual(expected);
  });
});

describe('toDescriptionBlocks', () => {
  it.each(LAYOUT_FIXTURES)('$name: 정한 블록으로 나눈다', ({ markdown, kinds: expected }) => {
    expect(kinds(toDescriptionBlocks(markdown, parse))).toEqual(expected);
  });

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
            { title: '**솔모가 없어요**', text: '빠질 걱정이 없어요' },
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
      expect(layout(TITLE, '### 헤드', '  - 가', '  - 나')[1]).toMatchObject({ content: [text('  - 가\n  - 나')] });
      expect(layout(TITLE, '## 질문', '**Q. 하나?**', '', '  - 가', '  - 나')[1]).toMatchObject({
        questions: [{ question: '**Q. 하나?**', answer: '  - 가\n  - 나' }],
      });
    });

    it('### 하나가 feature 하나가 된다', () => {
      expect(layout(TITLE, '## 특징', '### 헤드', '설명이에요.', '', photo(1), '### 길이', '짧아요.')).toEqual([
        HERO,
        { kind: 'section', heading: '특징', markdown: '' },
        { kind: 'feature', title: '헤드', emphasis: null, content: [text('설명이에요.'), photos(1)] },
        { kind: 'feature', title: '길이', emphasis: null, content: [text('짧아요.')] },
      ]);
    });

    it('제목 끝의 굵은 글자는 emphasis 가 되고, 가운데 있으면 제목에 남는다', () => {
      const [hero, feature, middle] = layout('# 솔모 없이, **한 올씩**', '### 잡히는 **9.8cm**', '### **한** 손');

      expect(hero).toMatchObject({ title: '솔모 없이,', emphasis: '한 올씩' });
      expect(feature).toMatchObject({ title: '잡히는', emphasis: '9.8cm' });
      expect(middle).toMatchObject({ title: '**한** 손', emphasis: null });
    });

    it('기울임만 있는 줄은 그 자리에서 evidence 가 된다', () => {
      expect(layout(TITLE, '### 헤드', '*소재: 스테인리스*', '', '설명')[1]).toMatchObject({
        content: [{ kind: 'evidence', markdown: '*소재: 스테인리스*' }, text('설명')],
      });
    });

    it('사진이 있는 번호 목록은 접지 않고 steps 가 된다', () => {
      expect(layout(TITLE, '## 사용 방법', '1. 대요.', '2. 빗어요.', '', photo(1))).toEqual([
        HERO,
        { kind: 'steps', heading: '사용 방법', content: [text('1. 대요.\n2. 빗어요.'), photos(1)] },
      ]);
    });

    it('글과 사진은 쓴 순서를 지키고, 떨어져 있던 사진은 모으지 않는다', () => {
      const [, feature, steps] = layout(
        TITLE,
        '### 헤드',
        photo(1),
        '',
        '글',
        '',
        photo(2),
        photo(3),
        '## 순서',
        '1. 하나',
        '',
        photo(4),
        '',
        '2. 둘',
        '',
        photo(5),
      );

      expect(feature).toMatchObject({ content: [photos(1), text('글'), photos(2, 3)] });
      expect(steps).toMatchObject({ content: [text('1. 하나'), photos(4), text('2. 둘'), photos(5)] });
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
            { question: '**Q. 되나요?**', answer: 'A. 네.\n\n더 있어요.' },
            { question: '**Q. 몇 개?**', answer: 'A. 50개' },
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
    ])('feature 가 담지 못하는 %s 는 제자리에 그대로 둔다', (_, body) => {
      expect(layout(TITLE, '### 헤드', body, '', '### 길이', '글').slice(1)).toEqual([
        { kind: 'plain', markdown: `### 헤드\n${body}` },
        { kind: 'feature', title: '길이', emphasis: null, content: [text('글')] },
      ]);
    });

    it.each([
      ['참조 링크로 읽히는 답', '**Q. Instructions?**\n[manual]: https://example.com'],
      ['목록으로 읽히는 답', '**Q. 둘?**\n2. 둘째 답'],
    ])('잘라 낸 글이 다르게 읽히면 구역을 제자리에 그대로 둔다: %s', (_, body) => {
      expect(layout(TITLE, '## 질문', body, '', '## 뒤', '글').slice(1)).toEqual([
        { kind: 'plain', markdown: `## 질문\n${body}` },
        { kind: 'folded', heading: '뒤', markdown: '글', questions: [] },
      ]);
    });

    it('다르게 읽히는 구역은 사진 3장이 있어도 원문 전체를 한 덩어리로 둔다', () => {
      const section = ['## 사용 시 주의사항', '**Q. 둘?**', '2. 답', '', photo(1), photo(2), photo(3), '', '끝'];

      expect(layout(TITLE, ...section)).toEqual([HERO, { kind: 'plain', markdown: section.join('\n') }]);
    });

    it('전각 공백은 잘라 내지 않는다', () => {
      const [hero, points] = layout('# 결\u3000**한 올**', '## 점', '- **소재**\u3000강철', '- **색** 검정\u3000');

      expect(hero).toMatchObject({ title: '결\u3000**한 올**', emphasis: null });
      expect(points).toMatchObject({
        items: [
          { title: '**소재**\u3000강철', text: '' },
          { title: '**색**', text: '검정\u3000' },
        ],
      });
    });

    it('공백이 아주 길게 이어져도 금방 나눈다', () => {
      const spaces = ' '.repeat(100_000);
      const started = Date.now();
      const [hero, points] = layout(`# 앞${spaces}뒤 **끝**`, '## 점', `- **가** 나${spaces}다`);

      expect(hero).toMatchObject({ title: `앞${spaces}뒤`, emphasis: '끝' });
      expect(points).toMatchObject({ items: [{ title: '**가**', text: `나${spaces}다` }] });
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('100번 겹친 인용도 금방 나눈다', () => {
      const started = Date.now();

      expect(kinds(layout(TITLE, '## 인용', `${'> '.repeat(100)}글`))).toEqual(['hero', 'folded']);
      expect(Date.now() - started).toBeLessThan(1000);
    });

    it('할 일 목록과 겹친 목록은 points 로 바꾸지 않는다', () => {
      expect(kinds(layout(TITLE, '## 목록', '- [ ] 하나'))).toEqual(['hero', 'folded']);
      expect(kinds(layout(TITLE, '## 목록', '- 하나', '  - 둘'))).toEqual(['hero', 'folded']);
    });

    it('붙여 쓴 목록의 해시태그 항목은 글이라 points 가 된다', () => {
      expect(layout(TITLE, '## 가', '- #a #b #c', '- text').slice(1)).toEqual([
        {
          kind: 'points',
          heading: '가',
          items: [
            { title: '#a #b #c', text: '' },
            { title: 'text', text: '' },
          ],
        },
      ]);
      expect(kinds(layout(TITLE, '## 가', '- #a #b #c', '', '- text'))).toEqual(['hero', 'folded']);
    });

    it('마지막 문단에 그려지는 사진이 있으면 해시태그 줄로 옮기지 않는다', () => {
      const last = `#a #b #c :product-image{fileId="${image(1).fileId}"}`;

      expect(layout('# T', '## A', 'one', '## B', '### color', 'two', '', last).slice(1)).toEqual([
        { kind: 'section', heading: 'B', markdown: '' },
        { kind: 'plain', markdown: `### color\ntwo\n\n${last}` },
        { kind: 'folded', heading: 'A', markdown: 'one', questions: [] },
      ]);
    });

    it.each([
      ['해시태그 줄 안', '#a #b #c :product-image{fileId="x"}'],
      ['해시태그 줄 뒤', '#a #b #c\n\n::product-image{fileId="x"}'],
      ['해시태그 줄 앞', 'A. 네 :product-image\n\n#a #b #c'],
    ])('깨진 사진이 있는 구역은 해시태그 줄까지 제자리에 그대로 둔다: %s', (_, end) => {
      expect(layout('# T', '## A', 'one', '## B', '### color', 'two', '', end).slice(1)).toEqual([
        { kind: 'plain', markdown: `## B\n### color\ntwo\n\n${end}` },
        { kind: 'folded', heading: 'A', markdown: 'one', questions: [] },
      ]);
    });

    it('깨진 사진이 제목에 있으면 글 전체를, 소개에 있으면 소개를 그대로 둔다', () => {
      expect(kinds(layout('# T :product-image{fileId="x"}', '## A', 'one'))).toEqual(['plain']);
      expect(layout('# T', '> 소개 :product-image', '', '## A', 'one')).toEqual([
        { kind: 'hero', title: 'T', emphasis: null, hook: null, image: null },
        { kind: 'plain', markdown: '> 소개 :product-image' },
        { kind: 'folded', heading: 'A', markdown: 'one', questions: [] },
      ]);
    });

    it('깨진 사진이 있는 특징은 구역 전체를 제자리에 그대로 둔다', () => {
      const section = ['### 헤드', '::product-image{fileId="x"}', '', '### 길이', '글'];

      expect(layout(TITLE, ...section, '', '## 뒤', '글').slice(1)).toEqual([
        { kind: 'plain', markdown: section.join('\n') },
        { kind: 'folded', heading: '뒤', markdown: '글', questions: [] },
      ]);
    });

    it('해시태그 줄은 접은 구역에 넣지 않고 맨 끝에 둔다', () => {
      expect(layout(TITLE, '## 가', '글', '', '#가 #나 #다').slice(1)).toEqual([
        { kind: 'folded', heading: '가', markdown: '글', questions: [] },
        { kind: 'plain', markdown: '#가 #나 #다' },
      ]);
      expect(kinds(layout(TITLE, '## 가', '#가 #나 #다', '', '글'))).toEqual(['hero', 'plain']);
    });
  });

  describe('대표 사진', () => {
    const primary = { fileId: image(9).fileId, alt: '' };
    const withPrimary = (markdown: string, given = primary) => toDescriptionBlocks(markdown, parse, given);

    it('제목이 있는 글은 대표 사진을 제목과 함께 맨 위에 둔다', () => {
      expect(withPrimary('# 브러쉬\n> 가벼워요')).toEqual([{ ...HERO, hook: '가벼워요', image: primary }]);
    });

    it('글이 다른 사진으로 시작하면 그 사진은 제목 아래에 남는다', () => {
      expect(withPrimary(`${TITLE}\n\n${photo(1)}\n\n끝`)).toEqual([
        { ...HERO, image: primary },
        { kind: 'gallery', images: [image(1)] },
        { kind: 'plain', markdown: '끝' },
      ]);
    });

    it('제목이 없는 예전 글은 대표 사진 아래에 글 전체를 그대로 둔다', () => {
      const markdown = '안녕하세요.\n\n## 소개\n글';

      expect(withPrimary(markdown)).toEqual([
        { kind: 'gallery', images: [primary] },
        { kind: 'plain', markdown },
      ]);
    });

    it.each([
      ['제목 다음', `${TITLE}\n\n${photo(1)}\n\n끝`],
      ['예전 글의 맨 앞', `${photo(1)}\n\n글`],
      ['주소로 넣은 사진', `![사진 1](https://file.almondyoung.com/files/public/${image(1).fileId})\n\n글`],
    ])('글이 같은 사진으로 시작하면 한 번만 그린다: %s', (_, markdown) => {
      const addressed = { fileId: `https://file.almondyoung.com/files/public/${image(1).fileId}`, alt: '' };

      for (const given of [image(1), addressed]) {
        const blocks = withPrimary(markdown, given);

        expect(blocks[0]).toMatchObject(
          blocks[0].kind === 'hero'
            ? { image: { ...given, alt: '사진 1' } }
            : { images: [{ ...given, alt: '사진 1' }] },
        );
        expect(JSON.stringify(blocks).split(image(1).fileId)).toHaveLength(2);
      }
    });

    it('바깥 주소의 대표 사진은 글의 주소와 똑같을 때만 한 번 그린다', () => {
      const outside = { fileId: 'https://image.example/a.png', alt: '' };

      expect(withPrimary(`![병](${outside.fileId})\n\n글`, outside)).toEqual([
        { kind: 'gallery', images: [{ ...outside, alt: '병' }] },
        { kind: 'plain', markdown: '\n\n글' },
      ]);
      expect(withPrimary(`![병](${outside.fileId}?w=1)\n\n글`, outside)).toEqual([
        { kind: 'gallery', images: [outside] },
        { kind: 'plain', markdown: `![병](${outside.fileId}?w=1)\n\n글` },
      ]);
    });

    it('글을 읽다가 오류가 나도 대표 사진은 맨 위에 둔다', () => {
      const broken = () => {
        throw new TypeError('broken');
      };

      expect(toDescriptionBlocks('글', broken, primary)).toEqual([
        { kind: 'gallery', images: [primary] },
        { kind: 'plain', markdown: '글' },
      ]);
    });

    it.each(PRIMARY_FIXTURES)('$name', ({ markdown, blocks }) => {
      expect(withPrimary(markdown, image(1))).toEqual(blocks);
    });

    it('같은 사진이 글 뒤쪽에 있으면 그 자리에도 남긴다', () => {
      const [hero, ...rest] = withPrimary(`${TITLE}\n\n글\n\n${photo(1)}`, image(1));

      expect(hero).toMatchObject({ kind: 'hero', image: image(1) });
      expect(JSON.stringify(rest)).toContain(image(1).fileId);
    });
  });

  describe('그대로 그리는 글', () => {
    it.each([
      ['참조 링크가 있는 글', '# 제목\n\n[링크][a]\n\n## 가\n글\n\n[a]: https://example.com'],
      ['각주가 있는 글', '# 제목\n\n글[^1]\n\n[^1]: 각주'],
      ['빈 글', ''],
    ])('%s', (_, markdown) => {
      expect(toDescriptionBlocks(markdown, parse)).toEqual([{ kind: 'plain', markdown }]);
    });

    it.each(UNCHANGED_FIXTURES)('$name', ({ markdown }) => {
      expect(toDescriptionBlocks(markdown, parse)).toEqual([{ kind: 'plain', markdown }]);
    });

    it.each([1, 2, 5])('나누다가 %d번째 읽기에서 오류가 나면 글 전체를 그대로 둔다', (failing) => {
      const markdown = '# 제목\n\n### 헤드\n글\n\n## 가\n글';
      let calls = 0;
      const broken = (piece: string) => {
        calls += 1;

        if (calls === failing) {
          throw new TypeError('broken');
        }

        return parse(piece);
      };

      expect(toDescriptionBlocks(markdown, broken)).toEqual([{ kind: 'plain', markdown }]);
      expect(calls).toBe(failing);
    });

    it('여러 줄 인용은 소개로 쓰지 않고 그대로 둔다', () => {
      expect(layout(TITLE, '> 하나', '> 둘')).toEqual([HERO, { kind: 'plain', markdown: '> 하나\n> 둘' }]);
    });
  });
});

describe('toInlineMarkdown', () => {
  it.each(['- 답', '1. 준비', '# 글', '점수 #', '**말**이에요', '> 말', '```', '| 가', '#태그'])(
    '%s 를 문단 안의 글로 읽는다',
    (inline) => {
      const [paragraph, ...others] = parse(toInlineMarkdown(inline)).children ?? [];

      expect(others).toEqual([]);
      expect(paragraph.type).toBe('heading');
      expect(toHtml(paragraph).replace(/<[^>]+>/g, '')).toBe(inline.replace(/\*\*/g, '').replace('>', '&gt;'));
    },
  );

  it('여러 줄 글은 그대로 둔다', () => {
    expect(toInlineMarkdown('가\n나')).toBe('가\n나');
  });
});
