import { finishDraft } from './compose-output';
import { toDescriptionBlocks, type DescriptionNode } from './description-layout';
import { createProductImageDirective, readProductImage } from './directive';
import type { ImageKind } from './draft';
import { toDraftSource, type DraftPhoto } from './draft-source';
import { COMPOSED_DRAFT } from './testing/fixtures';
import { parseMarkdown } from './testing/parse-markdown';

const fileIdOf = (n: number) => `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`;
const photo = (order: number, kind: ImageKind = '기타', content = '긴 설명이 있는 사진이에요.'): DraftPhoto => ({
  fileId: fileIdOf(order),
  order,
  kind,
  content,
});
const img = (order: number, alt = '') => createProductImageDirective({ fileId: fileIdOf(order), alt });
const lines = (...parts: string[]) => parts.join('\n');
const sourcesOf = (entries: Record<string, number[]>) =>
  new Map(Object.entries(entries).map(([id, orders]) => [id, orders.map(fileIdOf)]));
const finish = (written: string, photos: DraftPhoto[] = [], sources: Record<string, number[]> = {}) =>
  finishDraft(written, { photos, sources: sourcesOf(sources) }, parseMarkdown);

const KNOWN = { 'src-1': [], 'src-2': [], 'src-3': [], 'src-4': [] };

const MARKER = '[[src-1]]';

const combinationsOf = (parts: string[], length: number): string[][] =>
  length === 0 ? [[]] : combinationsOf(parts, length - 1).flatMap((head) => parts.map((part) => [...head, part]));

const writtenLinesOf = (markdown: string): string[][] => {
  const written: string[][] = [];
  const read = (node: DescriptionNode): string =>
    node.type === 'break' ? '\n/' : (node.value ?? (node.children ?? []).map(read).join(''));
  const walk = (node: DescriptionNode) => {
    if (node.type !== 'paragraph' && node.type !== 'heading') {
      (node.children ?? []).forEach(walk);

      return;
    }

    let isHard = false;
    const kept: string[] = [];

    for (const line of read(node).split(MARKER).join('').split('\n')) {
      const text = line.replace('/', '').replace(/ +/g, ' ').trim();

      isHard = isHard || line.startsWith('/');

      if (text) {
        kept.push(isHard && kept.length > 0 ? `/${text}` : text);
        isHard = false;
      }
    }

    written.push(kept);
  };

  walk(parseMarkdown(markdown));

  return written.filter((kept) => kept.length > 0);
};

const blocksOf = (markdown: string) => toDescriptionBlocks(markdown, parseMarkdown);
const kindsOf = (markdown: string) => blocksOf(markdown).map(({ kind }) => kind);

describe('finishDraft', () => {
  it('접히는 구역도 제목도 없으면 남은 사진을 끝에 둔다', () => {
    expect(finish('글', [photo(1)]).markdown).toBe(`글\n\n${img(1)}`);
    expect(finish('## 사용 방법', [photo(1)]).markdown).toBe(`## 사용 방법\n\n${img(1)}`);
  });

  it('근거 번호 자리에 그 문장의 사진을 고른 순서로, 처음 나온 곳에 한 번만 넣는다', () => {
    const { markdown } = finish(
      lines('# 제목', '', '### 하나', '글', '[[src-2,src-1]]', '', '### 둘', '글', '[[src-1]]', '[[src-3]]'),
      [photo(1), photo(2), photo(3)],
      { 'src-1': [2], 'src-2': [3, 1], 'src-3': [2, 3] },
    );

    expect(markdown).toBe(lines('# 제목', '', '### 하나', '글', '', img(1), img(2), img(3), '', '### 둘', '글'));
  });

  it('번호 단계의 사진은 그 단계 뒤에 넣는다', () => {
    const { markdown } = finish(
      lines('## 사용 방법', '1. 대요.', '[[src-4]]', '2. 빗어요. [[src-5]]', '   천천히요.', '3. 버려요.'),
      [photo(1), photo(2)],
      { 'src-4': [1], 'src-5': [2] },
    );

    expect(markdown).toBe(
      lines('## 사용 방법', '1. 대요.', '', img(1), '', '2. 빗어요.', '   천천히요.', '', img(2), '', '3. 버려요.'),
    );
  });

  it.each([
    ['목록', ['- 하나 [[src-1]]', '- 둘']],
    ['띄어 쓴 목록', ['- 하나 [[src-1]]', '', '- 둘']],
    ['여러 줄 인용', ['> 첫 줄 [[src-1]]', '> 둘째 줄', '> 셋째 줄']],
    ['여러 줄 인용의 끝', ['> 첫 줄', '> 둘째 줄 [[src-1]]']],
    ['겹친 목록', ['- 하나', '  - 안쪽 [[src-1]]', '- 둘']],
    ['표의 끝', ['| 가 | 나 |', '| --- | --- |', '| 다 | 라 [[src-1]] |']],
    ['표', ['| 가 | 나 |', '| --- | --- |', '| 다 [[src-1]] | 라 |', '| 마 | 바 |']],
    ['문단', ['첫 줄 [[src-1]]', '둘째 줄']],
    ['제목', ['### 제목 [[src-1]]', '글', '', '- 하나']],
  ])('%s 가운데를 사진으로 끊지 않는다', (_, block) => {
    const { markdown } = finish(lines(...block, '', '## 다음', '글'), [photo(1)], { 'src-1': [1] });
    const rest = block.map((line) => line.replace(' [[src-1]]', ''));

    expect(markdown).toBe(lines(...rest, '', img(1), '', '## 다음', '글'));
  });

  it.each(['[[src-1]]', '[[src-1,src-3]]', '[[src-1, src-3]]', '[[src-99,src-1]]', '[src-1]', '[src-1] [src-2]'])(
    '근거 표시는 글에 남기지 않는다: %p',
    (marker) => {
      expect(finish(`# 제목\n\n글이에요.\n${marker}`).markdown).toBe('# 제목\n\n글이에요.');
      expect(finish(`# 제목\n\n글이에요. ${marker}`).markdown).toBe('# 제목\n\n글이에요.');

      expect(finish(`# 제목\n\n글이에요.\n${marker}`, [photo(1)], { 'src-1': [1] }).markdown).toBe(
        `# 제목\n\n글이에요.\n\n${img(1)}`,
      );
    },
  );

  it.each([
    ['첫째 문단\n\n[[src-1]]\n\n둘째 문단', '첫째 문단\n\n둘째 문단'],
    ['첫째 문단\n\n[[src-1]]\n[[src-2]]\n\n[[src-3]]\n\n\n둘째 문단', '첫째 문단\n\n둘째 문단'],
    ['> 첫째\n>\n> [[src-1]]\n>\n> 둘째', '> 첫째\n>\n> \n>\n> 둘째'],
    ['> [[src-1]]\n> 둘째', '> \n> 둘째'],
    ['- 하나\n- [[src-1]]\n- 둘', '- 하나\n- \n- 둘'],
    ['- [[src-1]]\n  하나\n- 둘', '- 하나\n- 둘'],
    ['글\n\n[[src-1]]\n    이어지는 줄', '글\n\n이어지는 줄'],
    ['가볍고 [[src-1]]**튼튼해요**', '가볍고 **튼튼해요**'],
    ['가볍고 [[src-1]] 튼튼해요 [src-2]. 좋아요[[src-1]], 네.', '가볍고 튼튼해요. 좋아요, 네.'],
    ['10[[src-1]] [[src-2]].5ml', '10 .5ml'],
    ['10 [[src-1]].5ml', '10 .5ml'],
    ['10[[src-1]] ,5', '10 ,5'],
    ['문장 [[src-1]].', '문장.'],
    ['문장 [[src-1]], 5개', '문장, 5개'],
    ['1. [[src-1]]대요.', '1. 대요.'],
    ['| 가 [src-1] | 나 |', '| 가 | 나 |'],
    ['하나\n[[src-1]]\n## 둘', '하나\n## 둘'],
    ['하나\n\n\n둘 [[src-1]]', '하나\n\n\n둘'],
    ['하나\n[[src-1]] 둘', '하나\n둘'],
    ['하나 [[src-1]]\n둘', '하나\n둘'],
    ['하나  \n[[src-1]] 둘', '하나  \n둘'],
    ['하나\n[[src-1]]  \n둘', '하나  \n둘'],
    ['하나 [[src-1]]\n**둘**', '하나\n**둘**'],
    ['하나\n[[src-1]] **둘**', '하나\n**둘**'],
    ['![병](/a.png) [[src-1]]', '![병](/a.png)'],
    ['[[src-1]]\n![병](/a.png)', '![병](/a.png)'],
    ['글\uE000자\uE001 [[src-1]] 끝', '글\uE000자\uE001 끝'],
  ])('표시만 빼고 글과 링크와 줄바꿈은 남긴다: %p', (text, expected) => {
    expect(finish(text, [], KNOWN).markdown).toBe(expected);
  });

  it.each([
    ['끝 줄', ['| 가 | 나 |', '| --- | --- |', '| 다 | 라 |', '[[src-1]]']],
    ['여러 줄', ['| 가 | 나 |', '| --- | --- |', '| 다 | 라 |', '[[src-2]] [[src-1]]', '[[src-3]]  ']],
    ['가운데 줄', ['| 가 |', '| --- |', '[[src-1]]', '| 다 |']],
    ['제목 줄 바로 아래', ['| 가 |', '| --- |', '[[src-1]]']],
    ['인용 안', ['> | 가 |', '> | --- |', '> | 다 |', '> [[src-1]]']],
  ])('표에 붙은 줄이 근거 표시뿐이면 줄째 빼고 표 뒤에 사진을 넣는다: %s', (_, table) => {
    const kept = table.filter((line) => !line.includes('[[src-')).join('\n');
    const next = lines('', '## 다음', '글');

    expect(finish(lines(...table), [], KNOWN).markdown).toBe(kept);
    expect(finish(lines(...table, next), [photo(1)], { 'src-1': [1] }).markdown).toBe(lines(kept, '', img(1), next));
  });

  it('표에 붙은 줄에 근거 표시가 여럿이어도 표 아래의 빈 줄은 그대로다', () => {
    const table = lines('| 가 |', '| --- |', '| 다 |');

    expect(finish(`${table}\n[[src-1]] [[src-2]] [[src-3]]\n\n\n글`, [], KNOWN).markdown).toBe(`${table}\n\n\n글`);
  });

  it('칸이 있는 줄은 근거 표시만 빼고 남긴다', () => {
    const table = lines('| 가 | 나 |', '| --- | --- |');

    expect(finish(lines(table, '| [[src-1]] | |', '| 다 | 라 |'), [], KNOWN).markdown).toBe(
      lines(table, '| | |', '| 다 | 라 |'),
    );
  });

  it.each([
    '> 첫째\n> [[src-1]]\n> 둘째',
    '글\n\n--- [[src-1]]\n\n끝',
    '글\n\n[[src-1]]\n---\n\n끝',
    '글\\\n[[src-1]]\n\n끝',
    '글\n- [[src-1]]',
    '글\n--- [[src-1]]\n끝',
    '글이에요. **[[src-1]]**',
    '| 가 | 나 |\n| --- | --- |\n| 다 | [[src-1]]',
    '| 가 | 나 |\n| --- | --- |\n[[src-1]] | 다',
    '::prod[[src-1]]uct-image{fileId="x"}',
  ])('빼면 남은 글의 모양이 달라지는 근거 표시는 두고, 사진은 넣는다: %p', (text) => {
    expect(finish(text, [], KNOWN).markdown).toBe(text);

    const { markdown, unplaced } = finish(text, [photo(1)], { 'src-1': [1] });

    expect(markdown).toContain('[[src-1]]');
    expect(markdown).toContain(img(1));
    expect(unplaced).toEqual([]);
  });

  it.each([
    '색상을 선택하세요. [C1] 색상을 봐 주세요.',
    '[F1][F2]',
    '[[F1]] 버튼',
    '[[]] 와 [[없음]]',
    'https://a.example/src-1.png',
    'https://a.example/?sku=src-1',
    '모델 src-1 과 src-1, src-2',
    '[SRC-1] 과 [[SRC-1]]',
    '[src-1](https://a.example)',
    '[[src-1]](https://a.example)',
    '[[src-1]](/manual)',
    '[[[src-1]] 설명](https://a.example)',
    '[설명서 [[src-100]]](https://a.example)',
    '[설명서](https://a.example/[[src-1]])',
    '[설명서][가]\n\n[가]: /manual "[[src-1]]"',
    '[src-1]: /manual',
    '`[[src-1]]` 와 `배열[src-1]`',
    '글\n\n```\n값 [[src-1]]\n\n#가 #나 #다\n<!-- 메모 -->\n::product-image{fileId="x"}\n```\n\n끝',
    '글\n\n    [[src-1]]\n\n끝',
    '![src-1](https://a.example/a.png)',
    '[src-1]: https://a.example',
    '[src-1, 설명서]',
    '[[src-1, 설명서]]',
    '[[src-1',
    '글 끝 [[src-',
    '글 끝 [',
    '글 끝 [[s',
    '[S\n다음 줄',
    '글\uE000자\uE001',
  ])('근거 표시가 아닌 글자는 하나도 건드리지 않는다: %p', (text) => {
    expect(finish(text, [], KNOWN).markdown).toBe(text);
  });

  it.each([
    ['10[[src-1]]\n[[src-2]]20ml', '10\n20ml'],
    ['10[[src-1]]  \n[[src-2]]20ml', '10  \n20ml'],
    ['10 [[src-1]]\n[[src-2]]\n[[src-3]] 20ml', '10\n20ml'],
    ['첫째\n\n[[src-1]]  \n[[src-2]]\n\n둘째', '첫째\n\n둘째'],
    ['하나\n[[src-1]]) 둘', '하나\n) 둘'],
    ['제품 **[[src-1]]  \n사용법**', '제품 **[[src-1]]  \n사용법**'],
    ['제품 **[[src-1]]\n사용법**', '제품 **[[src-1]]\n사용법**'],
  ])('근거 표시를 빼도 앞뒤 줄을 잇지 않는다: %p', (text, expected) => {
    expect(finish(text, [], KNOWN).markdown).toBe(expected);
  });

  it.each([
    ['가', '나'],
    ['# 가', '나'],
    ['- 가', '나'],
    ['> 가', '나'],
    ['가 **', '나**'],
    ['**가', '나** 다'],
    ['**가**', '나'],
    ['가', '**나**'],
    ['가 *나', '* 다'],
    ['가 ~~', '나~~ 다'],
  ])('글과 표시와 빈칸과 줄바꿈을 어떻게 이어도 글과 줄바꿈을 잃지 않는다: %p %p', (open, close) => {
    const parts = ['값', MARKER, ' ', '\n', '  \n'];
    const drafts = [1, 2, 3, 4]
      .flatMap((length) => combinationsOf(parts, length))
      .filter((middle) => middle.includes(MARKER))
      .map((middle) => `${open}${middle.join('')}${close}`);
    const finished = drafts.map((draft) => ({ draft, markdown: finish(draft, [], KNOWN).markdown }));
    const lost = finished.filter(
      ({ draft, markdown }) => JSON.stringify(writtenLinesOf(markdown)) !== JSON.stringify(writtenLinesOf(draft)),
    );
    const left = /[*~]/.test(open + close) ? [] : finished.filter(({ markdown }) => markdown.includes(MARKER));

    expect(lost).toEqual([]);
    expect(left).toEqual([]);
  });

  it('문단이 통째로 근거 표시여도 그 근거의 사진을 앞 문단 뒤에 넣는다', () => {
    const { markdown } = finish('첫째\n\n[[src-1]]\n\n둘째', [photo(1)], { 'src-1': [1] });

    expect(markdown).toBe(lines('첫째', '', img(1), '', '둘째'));
  });

  it('여러 꼴이 섞인 긴 글에서 근거 표시와 해시태그만 빠지고 나머지 글자는 그대로다', () => {
    const cut = (text: string) => `\u0000${text}\u0001`;
    const marked = lines(
      '# 제목  **굵게** &amp; \\*별\\*',
      `> 소개${cut(' [[src-1]]')}`,
      '> 둘째 줄',
      '',
      '',
      `*   들여쓴 목록${cut(' [src-2]')}`,
      '    + 안쪽 [링크 [[src-1]]](https://a.example/?q=[[src-1]] "이름")',
      '',
      `${cut('[[src-3]]\n\n')}1) 하나${cut(' [[src-1,src-2]]')}`,
      '2) 둘  ',
      `${cut('   [[src-4]]\n')}   셋`,
      '',
      '| 가 | 나 |',
      '|:--|--:|',
      `| \`[[src-1]]\` | 다${cut(' [[src-1]]')} |`,
      '',
      '~~~js',
      'const a = [[src-1]];',
      '',
      '',
      '#가 #나 #다',
      '~~~',
      '',
      '글[^1] 과 [참조][가].',
      '*** [[src-2]]',
      '',
      '[가]: </a b> "[[src-1]]"',
      '[^1]: 각주',
      `${cut('\n#브러쉬 #속눈썹 #펌')}`,
    );
    const written = marked.replace(/[\0\u0001]/g, '');
    const expected = marked.replace(/\0[^\u0001]*\u0001/g, '');

    expect(finish(written, [], KNOWN)).toMatchObject({
      markdown: expected.trimEnd(),
      keywords: ['브러쉬', '속눈썹', '펌'],
    });
  });

  it('표시가 하나도 없는 글에도 사진을 모두 넣는다', () => {
    const { markdown } = finish(
      lines(
        '# 제목',
        '> 한 줄',
        '',
        '## 특징',
        '글',
        '',
        '## 사용 시 주의사항',
        '- 하나',
        '',
        '## 자주 묻는 질문',
        '글',
      ),
      [
        photo(1, '스펙표'),
        photo(2, '옵션색상', '핑크'),
        photo(3, '제품컷'),
        photo(4, '옵션색상', '블랙'),
        photo(5, '제품컷'),
      ],
    );

    expect(markdown).toBe(
      lines(
        '# 제목',
        '> 한 줄',
        '',
        img(3),
        '',
        '## 특징',
        '글',
        '',
        img(1),
        img(5),
        '',
        img(2, '핑크'),
        img(4, '블랙'),
        '',
        '## 사용 시 주의사항',
        '- 하나',
        '',
        '## 자주 묻는 질문',
        '글',
      ),
    );
  });

  it('옵션 색상 사진은 하나만 근거로 나와도 연달아 놓는다', () => {
    const { markdown } = finish(
      lines('### 색', '글', '[[src-1]]', '', '### 크기', '글', '[[src-2]]'),
      [photo(1, '옵션색상', '핑크'), photo(2), photo(3, '옵션색상', '화면마다 색이 조금씩 달라 보일 수 있어요.')],
      { 'src-1': [1, 2], 'src-2': [3] },
    );

    expect(markdown).toBe(lines('### 색', '글', '', img(2), img(1, '핑크'), img(3), '', '### 크기', '글'));
  });

  it.each(['## 사용 시 주의사항', '  ## **사용 시 주의사항** ##', '## __사용 시__ 주의사항', '사용 시 주의사항\n---'])(
    '접히는 구역이 근거로 든 사진은 종류와 상관없이 그 앞에 둔다: %p',
    (heading) => {
      const { markdown } = finish(
        lines(
          '# 제목',
          '',
          '### 특징',
          '글',
          '',
          heading,
          '- 화면과 달라요.',
          '[[src-6]]',
          '',
          '## 자주 묻는 질문',
          '**Q. 되나요?**',
          'A. 네 [[src-7]]',
        ),
        [photo(1, '옵션색상', '핑크'), photo(2), photo(3, '제품컷'), photo(4, '스펙표')],
        { 'src-6': [1, 2, 3], 'src-7': [4] },
      );
      const blocks = blocksOf(markdown);

      expect(markdown).toContain(lines('글', '', img(2), img(3), img(4), img(1, '핑크'), '', heading));
      expect(kindsOf(markdown)).toEqual(['hero', 'feature', 'folded', 'folded']);
      expect(blocks[0]).toMatchObject({ image: null });
    },
  );

  it.each([
    ['## 사용 시 [주의](https://example.com)사항', '- 하나'],
    ['## [사용 시 주의사항](https://example.com/a_(b))', '- 하나'],
    ['## 사용 시 주의사항', '### 보관\n그늘에 둬요.'],
    ['## 자주 묻는 질문', '**Q. 되나요?**\nA. 네.'],
    ['## 자주 묻는 질문', 'Q. 되나요?\nA. 네.'],
    ['## 자주 묻는 [질문](https://example.com/a_(b))', '되나요? 네.'],
    ['## 사용 시 [주의](<https://example.com/a)b>)사항', '- 하나'],
    ['## 사용 시 [주의](https://example.com "(안내")사항', '- 하나'],
    ['## 사용&#32;시 주의사항', '- 하나'],
    ['## 자주&#x20;묻는 질문', '되나요? 네.'],
  ])('주의사항과 질문 구역이 근거로 든 사진은 그 구역 바로 앞에 둔다: %p %p', (heading, body) => {
    const { markdown } = finish(
      lines('# 제목', '', '### 특징', '글', '', heading, body, '[[src-6]]'),
      [photo(1), photo(2)],
      { 'src-6': [1] },
    );

    expect(markdown).toBe(lines('# 제목', '', '### 특징', '글', '', img(1), '', img(2), '', heading, body));
    expect(kindsOf(markdown)).toContain('folded');
    expect(JSON.stringify(blocksOf(markdown).filter(({ kind }) => kind === 'folded'))).not.toContain(fileIdOf(1));
  });

  it('코드 안에 있는 제목 꼴의 줄은 구역으로 보지 않는다', () => {
    const text = lines('# 제목', '', '```', '## 사용 시 주의사항', '```', '', '글');
    const { markdown } = finish(lines(text, '[[src-6]]'), [photo(1)], { 'src-6': [1] });

    expect(markdown).toBe(lines(text, '', img(1)));
  });

  it('질문 구역이 특징으로 나뉘어 있어도 사진은 구역 앞에 둔다', () => {
    const text = lines('## 자주 묻는 질문', '### 보관', '**Q. 되나요?**');
    const { markdown } = finish(lines('# 제목', '', text, '[[src-6]]'), [photo(1)], { 'src-6': [1] });

    expect(markdown).toBe(lines('# 제목', '', img(1), '', text));
  });

  it('두 구역 사이에 다른 구역이 있으면 저마다 제 구역 앞에 둔다', () => {
    const caution = lines('## 사용 시 주의사항', '- 하나');
    const question = lines('## 자주 묻는 질문', '되나요? 네.');
    const { markdown } = finish(
      lines('# 제목', '', '글', '', caution, '[[src-6]]', '', '## 특징', '글', '', question, '[[src-7]]'),
      [photo(1), photo(2)],
      { 'src-6': [2], 'src-7': [1] },
    );

    expect(markdown).toBe(
      lines('# 제목', '', '글', '', img(2), '', caution, '', '## 특징', '글', '', img(1), '', question),
    );
  });

  it('제목이 비슷할 뿐인 구역의 사진은 그 자리에 둔다', () => {
    const text = lines('# 제목', '', '### 주의사항 확인 방법', '글');
    const { markdown } = finish(lines(text, '[[src-6]]'), [photo(1)], { 'src-6': [1] });

    expect(markdown).toBe(lines(text, '', img(1)));
  });

  it('접히는 구역보다 뒤에 나와도 특징이 근거로 든 사진은 특징에 둔다', () => {
    const { markdown } = finish(
      lines('# 제목', '', '## 사용 시 주의사항', '- 하나', '[[src-6]]', '', '## 특징', '글', '[[src-1]]'),
      [photo(1)],
      { 'src-6': [1], 'src-1': [1] },
    );

    expect(markdown).toBe(lines('# 제목', '', '## 사용 시 주의사항', '- 하나', '', '## 특징', '글', '', img(1)));
  });

  it('들여 쓴 제목과 밑줄로 쓴 제목 앞에서 구역을 끊는다', () => {
    const { markdown } = finish(
      lines('머리말', ' ### 하나 [[src-1]]', '글', '', '다음 구역', '---', '글', '[[src-2]]'),
      [photo(1), photo(2)],
      { 'src-1': [1], 'src-2': [2] },
    );

    expect(markdown).toBe(lines('머리말', ' ### 하나', '글', '', img(1), '', '다음 구역', '---', '글', '', img(2)));
  });

  it('색 이름에 섞인 표시를 사진 설명에 넣지 않는다', () => {
    const names = ['핑크 [[src-1]]', '블랙[[src-2]]', '레드 [src-1]', '"그린" <b>{x}'];
    const { markdown } = finish(
      '글',
      names.map((name, index) => photo(index + 1, '옵션색상', name)),
      { 'src-1': [] },
    );

    expect(markdown).toBe(lines('글', '', img(1, '핑크'), img(2, '블랙'), img(3, '레드'), img(4, '"그린" bx')));
  });

  it('제목 없는 글이면 제품컷도 뒤에 둔다', () => {
    expect(finish('글', [photo(1, '제품컷')]).markdown).toBe(`글\n\n${img(1)}`);
  });

  it.each([
    img(9),
    img(1),
    `::product-image{fileId='${fileIdOf(9)}'}`,
    `::product-image{fileId=${fileIdOf(9)} alt="a}b"}`,
    `::product-image[이름]{fileId="${fileIdOf(9)}"}`,
    `:::product-image{fileId="${fileIdOf(9)}"}\n:::`,
    `:<!-- -->:product-image{fileId="${fileIdOf(9)}"}`,
    `${img(1)}\n${img(1)}`,
  ])('모델이 쓴 사진은 모두 지우고, 확인한 사진만 한 번씩 넣는다: %p', (written) => {
    expect(finish(lines('# 제목', '', '글', '', written, '', '끝'), [photo(1)], KNOWN).markdown).toBe(
      lines('# 제목', '', '글', '', '끝', '', img(1)),
    );
  });

  it.each([
    [`:::product-image{fileId="${fileIdOf(9)}"}\n사용 전\n흔들어 주세요.\n:::`, '사용 전\n흔들어 주세요.'],
    [`글 :product-image{fileId="${fileIdOf(9)}"} 이어서`, '글 이어서'],
    [`글\n${img(9)}\n이어서`, '글\n\n이어서'],
    [`> 글\n>\n> ${img(9)}\n> 이어서`, '> 글\n>\n> \n> 이어서'],
    [`글 **:product-image{fileId="${fileIdOf(9)}"}** 이어서`, '글 이어서'],
    [`글\n\n**:product-image{fileId="${fileIdOf(9)}"}**\n\n끝`, '글\n\n끝'],
    [`**글 :product-image{fileId="${fileIdOf(9)}"}** 이어서`, '**글** 이어서'],
    [`[글 :product-image{fileId="${fileIdOf(9)}"}](https://a.example)`, '[글](https://a.example)'],
    [`*가 **:product-image{fileId="${fileIdOf(9)}"}***`, '*가*'],
    [`:::product-image[이름]{fileId="${fileIdOf(9)}"}\n글\n:::`, '글'],
    [`::::product-image\n:::product-image\n글\n\n${img(9)}\n:::\n::::\n\n끝`, '글\n\n끝'],
  ])('모델이 쓴 사진 옆의 글을 남긴다: %p', (written, kept) => {
    expect(finish(written).markdown).toBe(kept);
  });

  it.each([
    `글\n- ${img(9)}\n\n끝`,
    `글\n${img(9)}\n===`,
    `글:product-image{fileId="${fileIdOf(9)}"}===`,
    `*글*:product-image{fileId="${fileIdOf(9)}"}*글*`,
    `| 가 |\n| --- |\n| :product-image{fileId="x"} |\n| 나 |`,
    `[:product-image{fileId="${fileIdOf(9)}"}][가]\n\n[가]: /manual`,
    `# :product-image{fileId="${fileIdOf(9)}"}\n글`,
    `글[^1]\n\n[^1]: :product-image{fileId="${fileIdOf(9)}"}`,
  ])('모델이 쓴 사진은 둘레의 꼴이 바뀌더라도 지운다: %p', (written) => {
    const { markdown } = finish(written);

    expect(markdown).not.toContain('product-image');
    expect(markdown).toContain('글'.repeat(written.includes('글') ? 1 : 0));
  });

  it.each([
    '::product-image{fileId="x" alt="사진} 사용 전 흔들어 주세요.',
    '::product-image{fileId="x" Shake well.\n## 다음 구역',
    '글 ::product-image{fileId="x" alt="가"}이어서',
    '[설명서](https://a.example/::product-image{fileId="x"})',
    '[설명서](https://a.example "::product-image{fileId=1}")',
    '<https://a.example/:product-image{fileId=1}>',
    '`::product-image{fileId="x"}`',
  ])('파서가 사진으로 읽지 않는 글은 건드리지 않는다: %p', (text) => {
    expect(finish(text).markdown).toBe(text);
  });

  it('글에 적힌 fileId 때문에 사진이 빠지지 않는다', () => {
    const text = `파일은 fileId="${fileIdOf(1)}" 예요.`;

    expect(finish(text, [photo(1)]).markdown).toBe(lines(text, '', img(1)));
  });

  it('해시태그 줄을 빼서 검색 키워드로 돌려준다', () => {
    const { markdown, keywords } = finish(
      lines('# 제목', '', '글', '#브러쉬 #속눈썹, #브러쉬', '#펌 [[src-1]]'),
      [],
      KNOWN,
    );

    expect(markdown).toBe('# 제목\n\n글');
    expect(keywords).toEqual(['브러쉬', '속눈썹', '펌']);
  });

  it.each(['#가', '#가 #나', '#가\n#나', '#가 [[src-1]]\n[[src-2]]\n\n'])(
    '마지막 문단이 해시태그뿐이면 하나나 둘이어도 검색 키워드로 돌려준다: %p',
    (tags) => {
      const { markdown, keywords } = finish(`# 제목\n\n글\n\n${tags}`, [photo(1)]);

      expect(markdown).toBe(lines('# 제목', '', '글', '', img(1)));
      expect(keywords).toEqual(tags.includes('#나') ? ['가', '나'] : ['가']);
    },
  );

  it.each([
    '#제목이에요\n\n글',
    '글\n\n#가 #나\n\n끝',
    '글\n\n#가 좋아요',
    '글\n\n#[설명서](/manual)',
    '글\n\n#[설명서][1] #나 #다\n\n[1]: /manual',
    '글\n\n#**가** #`나` #다',
    '글\n\n[1]: /manual\n\n```\n#가 #나 #다\n```',
    '글\n\n#가 #나\n---',
    '#가 #나 #다\n===\n글',
    '# 색소 #1 #2\n글',
  ])('제목과 글 가운데의 짧은 해시태그는 그대로 둔다: %p', (text) => {
    expect(finish(text)).toMatchObject({ markdown: text, keywords: [] });
  });

  it.each([
    ['```markdown', '```'],
    ['```', '```'],
    ['~~~~md', '~~~~'],
    ['<!-- 초안 -->\n```markdown', '```\n'],
    ['```markdown', ''],
  ])('답 전체가 코드 울타리 안에 있으면 울타리를 벗기고 쓴다: %p %p', (open, close) => {
    const body = lines('# 제목', '> 소개', '', '### 하나', '글 [[src-1]]', '', '#가 #나 #다');
    const { markdown, keywords } = finish(lines(open, body, close), [photo(1), photo(2, '제품컷')], { 'src-1': [1] });

    expect(markdown).toBe(lines('# 제목', '> 소개', '', img(2), '', '### 하나', '글', '', img(1)));
    expect(keywords).toEqual(['가', '나', '다']);
  });

  it('답의 일부만 코드 울타리 안에 있으면 울타리를 남긴다', () => {
    const text = lines('```', '값', '```', '', '글');

    expect(finish(text).markdown).toBe(text);
  });

  it.each([
    ['닫지 않은 울타리', lines('```', '값')],
    ['닫지 않은 상자', lines(':::note', '안쪽 글')],
    ['닫지 않은 pre', lines('<pre>', '값')],
  ])('%s 안에는 사진을 넣지 않고 그 앞에 넣는다', (_, tail) => {
    const photos = [photo(1), photo(2), photo(3, '옵션색상', '핑크')];
    const { markdown, unplaced } = finish(lines('# 제목', '', '### 하나 [[src-1]]', '글', '', tail), photos, {
      'src-1': [1],
    });

    expect(markdown).toBe(lines('# 제목', '', '### 하나', '글', '', img(1), '', img(2), '', img(3, '핑크'), '', tail));
    expect(unplaced).toEqual([]);
  });

  it('넣은 사진은 모두 파서가 사진 표시로 읽는다', () => {
    const { written, photos, sources } = COMPOSED_DRAFT;

    for (let end = 0; end <= written.length; end += 7) {
      const { markdown, unplaced } = finishDraft(written.slice(0, end), { photos, sources }, parseMarkdown);
      const shown = (parseMarkdown(markdown).children ?? []).flatMap((node) => readProductImage(node)?.fileId ?? []);

      expect(shown.sort()).toEqual(markdown ? photos.map(({ fileId }) => fileId).sort() : []);
      expect(unplaced).toEqual(markdown ? [] : photos.map(({ fileId }) => fileId));
    }
  });

  it('파서가 사진 표시로 읽지 못한 사진은 넣지 못했다고 알린다', () => {
    const { markdown, unplaced } = finish('글', [photo(1), { ...photo(2), fileId: 'broken' }]);

    expect(markdown).toBe(`글\n\n${img(1)}`);
    expect(unplaced).toEqual(['broken']);
  });

  it('파일 번호가 없는 사진도 장마다 넣지 못했다고 알린다', () => {
    const images = [
      { ...photo(1) },
      { order: 2, content: '글' },
      { ...photo(3), fileId: 7 },
      { ...photo(4), fileId: ' ' },
    ];
    const { analysis, photos, sources } = toDraftSource({ images });
    const { markdown, unplaced } = finishDraft('글', { photos, sources }, parseMarkdown);

    expect(analysis.images).toHaveLength(1);
    expect(markdown).toBe(`글\n\n${img(1)}`);
    expect(unplaced).toEqual(['', '', '']);
  });

  it('메모 주석을 지우고, 남는 글이 없으면 빈 글을 돌려준다', () => {
    expect(finish('<!-- 확인 필요 -->\n글').markdown).toBe('글');
    expect(finish('#가 #나 #다\n[[src-1]]', [photo(1)], { 'src-1': [1] })).toMatchObject({
      markdown: '',
      keywords: ['가', '나', '다'],
    });
  });

  it('기본 양식으로 쓴 글이 사진 중심 틀로 그려진다', () => {
    const { written, photos, sources, markdown } = COMPOSED_DRAFT;
    const finished = finishDraft(written, { photos, sources }, parseMarkdown);

    expect(finished.markdown).toBe(markdown);
    expect(kindsOf(finished.markdown)).toEqual(COMPOSED_DRAFT.kinds);
  });
});
