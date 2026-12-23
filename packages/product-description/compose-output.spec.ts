import { appendUnusedImages, finishDraft } from './compose-output';
import { toDescriptionBlocks } from './description-layout';
import { createProductImageDirective } from './directive';
import type { ImageKind } from './draft';
import type { DraftPhoto } from './draft-source';
import { COMPOSED_DRAFT } from './testing/fixtures';
import { parseMarkdown } from './testing/parse-markdown';

const A = '018f70fb-8a0f-7d44-9f1b-4d6f563a1111';
const B = '018f70fb-8a0f-7d44-9f1b-4d6f563a2222';
const C = '018f70fb-8a0f-7d44-9f1b-4d6f563a3333';

describe('appendUnusedImages', () => {
  it('본문에 통째로 안 쓰인 이미지를 올린 순서대로 해시태그 줄 바로 위에 덧붙인다', () => {
    const markdown = [
      `:::cover{fileId="${B}" alt="" kicker="K"}`,
      '## 제목',
      ':::',
      '',
      '#네일 #젤',
      '',
      '<!-- 확인 필요: 용량 -->',
    ].join('\n');

    expect(appendUnusedImages(markdown, [A, B, C])).toBe(
      [
        `:::cover{fileId="${B}" alt="" kicker="K"}`,
        '## 제목',
        ':::',
        '',
        `::product-image{fileId="${A}" alt=""}`,
        `::product-image{fileId="${C}" alt=""}`,
        '',
        '#네일 #젤',
        '',
        '<!-- 확인 필요: 용량 -->',
      ].join('\n'),
    );
  });

  it('해시태그 줄이 없으면 맨 끝에 붙이고, 다 쓰였으면 그대로 둔다', () => {
    expect(appendUnusedImages('본문', [A])).toBe(`본문\n\n::product-image{fileId="${A}" alt=""}`);
    expect(appendUnusedImages(`::product-image{fileId="${A}" alt=""}`, [A])).toBe(
      `::product-image{fileId="${A}" alt=""}`,
    );
  });

  it('제목(## )은 해시태그 줄로 보지 않는다', () => {
    expect(appendUnusedImages('## 사용 방법', [A])).toBe(`## 사용 방법\n\n::product-image{fileId="${A}" alt=""}`);
  });

  it('접히는 구역이 있으면 그 앞에 둔다', () => {
    expect(appendUnusedImages('# 제목\n\n글\n\n## 자주 묻는 질문\n\n질문\n\n## 사용 시 주의사항\n- 하나', [A])).toBe(
      `# 제목\n\n글\n\n::product-image{fileId="${A}" alt=""}\n\n## 자주 묻는 질문\n\n질문\n\n## 사용 시 주의사항\n- 하나`,
    );
  });
});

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

describe('finishDraft', () => {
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
    '[[ f9 , X3 ]]',
    '[[]]',
    '[[없음]]',
    '\\[\\[F1\\]\\]',
    '[[F1,\nF2]]',
    '[F1, F2]',
    '[[F1',
    '[[F1]',
    '[[[F1]]]',
    '**[[F1]]**',
    '- [[F1]]',
    '[',
  ])('어떤 표시도 글에 남기지 않는다: %p', (marker) => {
    expect(finish(`# 제목\n\n글이에요.\n${marker}`).markdown).toBe('# 제목\n\n글이에요.');
    expect(finish(`# 제목\n\n글이에요.\n${marker}`, [photo(1)], { F1: [1] }).markdown).toBe(
      `# 제목\n\n글이에요.\n\n${img(1)}`,
    );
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

  it('접히는 구역이 옵션 색상 사진을 가져가지 않는다', () => {
    const { markdown } = finish(
      lines('# 제목', '', '## 사용 시 주의사항', '- 화면과 달라요.', '[[C1]]'),
      [photo(1, '옵션색상', '핑크'), photo(2)],
      { C1: [1, 2] },
    );

    expect(markdown).toBe(
      lines('# 제목', '', img(1, '핑크'), '', '## 사용 시 주의사항', '- 화면과 달라요.', '', img(2)),
    );
  });

  it('제목 없는 글이면 제품컷도 뒤에 둔다', () => {
    expect(finish('글', [photo(1, '제품컷')]).markdown).toBe(`글\n\n${img(1)}`);
  });

  it('양식이 적어 둔 사진은 그대로 두고, 깨진 사진 표시는 뺀다', () => {
    const { markdown } = finish(
      lines(
        '# 제목',
        '',
        img(1, '배너'),
        '',
        '::product-image{fileId="사진 1" alt="a}b"}',
        '',
        '글 :product-image[x]{fileId=x}',
      ),
      [photo(1), photo(2)],
    );

    expect(markdown).toBe(lines('# 제목', '', img(1, '배너'), '', '글', '', img(2)));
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
    expect(toDescriptionBlocks(finished.markdown, parseMarkdown).map(({ kind }) => kind)).toEqual(COMPOSED_DRAFT.kinds);
  });
});
