import { finishDraft } from './compose-output';
import { toDescriptionBlocks } from './description-layout';
import { createProductImageDirective } from './directive';
import type { ImageKind } from './draft';
import type { DraftPhoto } from './draft-source';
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
  finishDraft(written, { photos, sources: sourcesOf(sources) });

const blocksOf = (markdown: string) => toDescriptionBlocks(markdown, parseMarkdown);
const kindsOf = (markdown: string) => blocksOf(markdown).map(({ kind }) => kind);

describe('finishDraft', () => {
  it('접히는 구역도 제목도 없으면 남은 사진을 끝에, 끝의 짧은 해시태그 위에 둔다', () => {
    expect(finish('글', [photo(1)]).markdown).toBe(`글\n\n${img(1)}`);
    expect(finish('글\n\n#가 #나', [photo(1)]).markdown).toBe(`글\n\n${img(1)}\n\n#가 #나`);
    expect(finish('## 사용 방법', [photo(1)]).markdown).toBe(`## 사용 방법\n\n${img(1)}`);
  });

  it('근거 번호 자리에 그 문장의 사진을 고른 순서로, 처음 나온 곳에 한 번만 넣는다', () => {
    const { markdown } = finish(
      lines('# 제목', '', '### 하나', '글', '[[F2,F1]]', '', '### 둘', '글', '[[F1]]', '[[F3]]'),
      [photo(1), photo(2), photo(3)],
      { F1: [2], F2: [3, 1], F3: [2, 3] },
    );

    expect(markdown).toBe(lines('# 제목', '', '### 하나', '글', '', img(1), img(2), img(3), '', '### 둘', '글'));
  });

  it('번호 단계의 사진은 그 단계 뒤에 넣는다', () => {
    const { markdown } = finish(
      lines('## 사용 방법', '1. 대요.', '[[U1]]', '2. 빗어요. [[U2]]', '   천천히요.', '3. 버려요.'),
      [photo(1), photo(2)],
      { U1: [1], U2: [2] },
    );

    expect(markdown).toBe(
      lines('## 사용 방법', '1. 대요.', '', img(1), '', '2. 빗어요.', '   천천히요.', '', img(2), '', '3. 버려요.'),
    );
  });

  it.each([
    ['목록', ['- 하나 [[F1]]', '- 둘']],
    ['띄어 쓴 목록', ['- 하나 [[F1]]', '', '- 둘']],
    ['표', ['| 가 | 나 |', '| --- | --- |', '| 다 [[F1]] | 라 |', '| 마 | 바 |']],
    ['표 사이의 줄', ['| 가 |', '| --- |', '[[F1]]', '| 다 |']],
    ['문단', ['첫 줄 [[F1]]', '둘째 줄']],
    ['제목', ['### 제목 [[F1]]', '글', '', '- 하나']],
  ])('%s 가운데를 사진으로 끊지 않는다', (_, block) => {
    const { markdown } = finish(lines(...block, '', '## 다음', '글'), [photo(1)], { F1: [1] });
    const rest = block.filter((line) => line !== '[[F1]]').map((line) => line.replace(' [[F1]]', ''));

    expect(markdown).toBe(lines(...rest, '', img(1), '', '## 다음', '글'));
  });

  it.each([
    '[[F1]]',
    '[[ f1 , X3 ]]',
    '[[]]',
    '[[없음]]',
    '\\[\\[F1\\]\\]',
    '[[F1,\nF2]]',
    '[F1, F2]',
    '[F1]',
    '[F1] [F2]',
    '[[F1',
    '[[F1]',
    '[[[F1]]]',
    '[[F1], [F2]]',
    '[[F1, [F2]], U1]]',
    '[[F1,\nU2',
    '[[F1, U',
    '[[F1\n\n',
    '**[[F1]]**',
    '- [[F1]]',
    '[F1]]',
    '[',
  ])('어떤 표시도 글에 남기지 않는다: %p', (marker) => {
    const known = { F1: [], F2: [] };

    expect(finish(`# 제목\n\n글이에요.\n${marker}`, [], known).markdown).toBe('# 제목\n\n글이에요.');

    if (/^\\?\[/.test(marker)) {
      expect(finish(`# 제목\n\n글이에요. ${marker}`, [], known).markdown).toBe('# 제목\n\n글이에요.');
    }

    expect(finish(`# 제목\n\n글이에요.\n${marker}`, [photo(1)], { F1: [1], F2: [] }).markdown).toBe(
      `# 제목\n\n글이에요.\n\n${img(1)}`,
    );
  });

  it('깨진 표시 뒤에 이어지는 글과 링크는 남긴다', () => {
    const { markdown } = finish('하나 [[F1], [F2] 둘\n\n[[F1\n\n[링크](https://a.example)', [], { F1: [], F2: [] });

    expect(markdown).toBe('하나 둘\n\n[링크](https://a.example)');
  });

  it('홑괄호는 아는 번호가 문장이나 줄 끝에 있을 때만 뺀다', () => {
    const known = { F1: [], C1: [] };

    expect(finish('가벼워요 [F1]. 튼튼해요.[C1] 좋아요.', [], known).markdown).toBe('가벼워요. 튼튼해요. 좋아요.');
    expect(finish('| 가 [F1] | 나 |', [], known).markdown).toBe('| 가 | 나 |');

    for (const text of [
      '색상 코드 [C7]',
      '색상 [C1] 이에요.',
      '[F1](https://a.example)',
      '설명서 [F1](https://a.example)',
      '[F1]: https://a.example',
    ]) {
      expect(finish(text, [], known).markdown).toBe(text);
    }
  });

  it('문장 안의 표시만 빼고 글자는 남긴다', () => {
    expect(finish('가볍고 [[F1]] 튼튼해요. [C1] 색이에요. [링크](https://a.example)').markdown).toBe(
      '가볍고 튼튼해요. [C1] 색이에요. [링크](https://a.example)',
    );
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
      lines('### 색', '글', '[[F1]]', '', '### 크기', '글', '[[F2]]'),
      [photo(1, '옵션색상', '핑크'), photo(2), photo(3, '옵션색상', '화면마다 색이 조금씩 달라 보일 수 있어요.')],
      { F1: [1, 2], F2: [3] },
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
          '[[C1]]',
          '',
          '## 자주 묻는 질문',
          '**Q. 되나요?**',
          'A. 네 [[C2]]',
        ),
        [photo(1, '옵션색상', '핑크'), photo(2), photo(3, '제품컷'), photo(4, '스펙표')],
        { C1: [1, 2, 3], C2: [4] },
      );
      const blocks = blocksOf(markdown);

      expect(markdown).toContain(lines('글', '', img(2), img(3), img(4), '', img(1, '핑크'), '', heading));
      expect(kindsOf(markdown)).toEqual(['hero', 'feature', 'folded', 'folded']);
      expect(blocks[0]).toMatchObject({ image: null });
    },
  );

  it('접히는 구역보다 뒤에 나와도 특징이 근거로 든 사진은 특징에 둔다', () => {
    const { markdown } = finish(
      lines('# 제목', '', '## 사용 시 주의사항', '- 하나', '[[C1]]', '', '## 특징', '글', '[[F1]]'),
      [photo(1)],
      { C1: [1], F1: [1] },
    );

    expect(markdown).toBe(lines('# 제목', '', '## 사용 시 주의사항', '- 하나', '', '## 특징', '글', '', img(1)));
  });

  it('들여 쓴 제목과 밑줄로 쓴 제목 앞에서 구역을 끊는다', () => {
    const { markdown } = finish(
      lines('머리말', ' ### 하나 [[F1]]', '글', '', '다음 구역', '---', '글', '[[F2]]'),
      [photo(1), photo(2)],
      { F1: [1], F2: [2] },
    );

    expect(markdown).toBe(lines('머리말', ' ### 하나', '글', '', img(1), '', '다음 구역', '---', '글', '', img(2)));
  });

  it('색 이름에 섞인 표시를 사진 설명에 넣지 않는다', () => {
    const names = ['핑크 [[F1]]', '블랙[[F1', '레드 [F1]', '"그린" <b>{x}'];
    const { markdown } = finish(
      '글',
      names.map((name, index) => photo(index + 1, '옵션색상', name)),
      { F1: [] },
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
    `::product-image{fileId="${fileIdOf(9)}"\nalt="가"}`,
    `::product-image[이름]{fileId="${fileIdOf(9)}"}`,
    `::product-image{fileId="${fileIdOf(9)}`,
    `:::product-image{fileId="${fileIdOf(9)}"}\n:::`,
    `:<!-- -->:product-image{fileId="${fileIdOf(9)}"}`,
    `::prod[[F1]]uct-image{fileId="${fileIdOf(9)}"}`,
    `${img(1)}\n${img(1)}`,
  ])('모델이 쓴 사진은 모두 지우고, 확인한 사진만 한 번씩 넣는다: %p', (written) => {
    expect(finish(lines('# 제목', '', '글', '', written, '', '끝'), [photo(1)]).markdown).toBe(
      lines('# 제목', '', '글', '', '끝', '', img(1)),
    );
  });

  it('글에 적힌 fileId 때문에 사진이 빠지지 않는다', () => {
    const text = `파일은 fileId="${fileIdOf(1)}" 예요.`;

    expect(finish(text, [photo(1)]).markdown).toBe(lines(text, '', img(1)));
  });

  it('해시태그 줄을 빼서 검색 키워드로 돌려준다', () => {
    const { markdown, keywords } = finish(lines('# 제목', '', '글', '#브러쉬 #속눈썹, #브러쉬', '#펌 [[F1]]'));

    expect(markdown).toBe('# 제목\n\n글');
    expect(keywords).toEqual(['브러쉬', '속눈썹', '펌']);
  });

  it.each(['#제목이에요\n\n글', '#가 #나 #다\n===\n글', '# 색소 #1 #2\n글'])(
    '제목은 해시태그로 보지 않는다: %p',
    (text) => {
      expect(finish(text)).toEqual({ markdown: text, keywords: [] });
    },
  );

  it('메모 주석을 지우고, 남는 글이 없으면 빈 글을 돌려준다', () => {
    expect(finish('<!-- 확인 필요 -->\n글').markdown).toBe('글');
    expect(finish('#가 #나 #다\n[[F1]]', [photo(1)], { F1: [1] })).toEqual({
      markdown: '',
      keywords: ['가', '나', '다'],
    });
  });

  it('기본 양식으로 쓴 글이 사진 중심 틀로 그려진다', () => {
    const { written, photos, sources, markdown } = COMPOSED_DRAFT;
    const finished = finishDraft(written, { photos, sources });

    expect(finished.markdown).toBe(markdown);
    expect(kindsOf(finished.markdown)).toEqual(COMPOSED_DRAFT.kinds);
  });
});
