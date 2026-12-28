import type { DescriptionBlock } from '../description-layout';
import { createProductImageDirective } from '../directive';
import type { DraftPhoto } from '../draft-source';

export const photo = (n: number, alt = `사진 ${n}`) =>
  createProductImageDirective({ fileId: `018f70fb-8a0f-7d44-9f1b-4d6f563a000${n}`, alt });

const draft = `# 솔모 없이, **결을 한 올씩**

> 엉킨 가닥을 [정리](https://example.com/hook)하는 *브러쉬*

${photo(1)}

## 이런 분께 추천해요
- 재시술이 잦았던 분
- **작업**이 오래 걸리던 분
- **소재**: 스테인리스
- **[가벼워요](https://example.com/point)** 오래 써도 편해요

## 제품 특징
### 솔모 없는 **헤드**
원하는 부분의 결을 정돈해요. [자세히](https://example.com/a)

*헤드 소재: 스테인리스*

${photo(2)}

### 한 손에 잡히는 9.8cm
잡기 좋은 길이예요.

## 사용 방법
1. 가볍게 대 주세요.
2. **천천히** 빗어 주세요.

## 사용 시 주의사항
- 눈에 닿지 않게 써 주세요.

## 자주 묻는 질문
**Q. 구부려도 되나요?**
A. 네, *돼요*.

**Q. 몇 개인가요?**
A. 50개예요.

#브러쉬 #속눈썹 #펌
`;

type Kind = DescriptionBlock['kind'];

const DRAFT_KINDS: Kind[] = ['hero', 'points', 'section', 'feature', 'feature', 'folded', 'folded', 'folded', 'plain'];

const DRAFT_FILE = '018f70fb-8a0f-7d44-9f1b-4d6f563a000';

const taken = (n: number, alt = '') => createProductImageDirective({ fileId: `${DRAFT_FILE}${n}`, alt });

const draftPhoto = (n: number, kind: DraftPhoto['kind'], content: string): DraftPhoto => ({
  fileId: `${DRAFT_FILE}${n}`,
  order: n,
  kind,
  content,
});

export const COMPOSED_DRAFT: {
  written: string;
  photos: DraftPhoto[];
  sources: Map<string, string[]>;
  markdown: string;
  kinds: Kind[];
} = {
  written: `# 솔모 없이, **결을 한 올씩**

> 엉킨 가닥을 정리하는 브러쉬

## 이런 점이 좋아요
- **솔모가 없어요** 빠질 걱정이 없어요.
- **구부러져요** 눈꼬리까지 닿아요.

## 제품 특징
### 구부리는 **헤드**
각도를 바꿔 잡아요.

*헤드 길이: 2.5cm*
[[src-2]]

### 네 가지 **색**
작업대에서 바로 구분돼요.
[[src-3]]

## 사용 방법
1. 가볍게 대 주세요.
[[src-4]]
2. 천천히 빗어 주세요.
[[src-5]]

## 사용 시 주의사항
- 눈에 닿지 않게 써 주세요.
[[src-6]]

#브러쉬 #속눈썹 #펌`,
  photos: [
    draftPhoto(1, '제품컷', '브러쉬를 펼친 모습이에요.'),
    draftPhoto(2, '스펙표', '헤드 길이 2.5cm'),
    draftPhoto(3, '옵션색상', '핑크'),
    draftPhoto(4, '옵션색상', '블랙'),
    draftPhoto(5, '옵션색상', '화이트'),
    draftPhoto(6, '사용예시', '브러쉬를 대는 모습이에요.'),
    draftPhoto(7, '기타', '포장 상자가 놓여 있어요.'),
  ],
  sources: new Map([
    ['src-1', []],
    ['src-2', [`${DRAFT_FILE}2`]],
    ['src-3', [`${DRAFT_FILE}3`]],
    ['src-4', [`${DRAFT_FILE}6`]],
    ['src-5', [`${DRAFT_FILE}6`]],
    ['src-6', []],
  ]),
  markdown: `# 솔모 없이, **결을 한 올씩**

> 엉킨 가닥을 정리하는 브러쉬

${taken(1)}

## 이런 점이 좋아요
- **솔모가 없어요** 빠질 걱정이 없어요.
- **구부러져요** 눈꼬리까지 닿아요.

## 제품 특징
### 구부리는 **헤드**
각도를 바꿔 잡아요.

*헤드 길이: 2.5cm*

${taken(2)}

### 네 가지 **색**
작업대에서 바로 구분돼요.

${taken(3, '핑크')}
${taken(4, '블랙')}
${taken(5, '화이트')}

## 사용 방법
1. 가볍게 대 주세요.

${taken(6)}

2. 천천히 빗어 주세요.

${taken(7)}

## 사용 시 주의사항
- 눈에 닿지 않게 써 주세요.`,
  kinds: ['hero', 'points', 'section', 'feature', 'feature', 'steps', 'folded'],
};

export const LAYOUT_FIXTURES: { name: string; kinds: Kind[]; markdown: string }[] = [
  { name: 'AI 초안', kinds: DRAFT_KINDS, markdown: draft },
  { name: '사진 자리를 코드가 정한 AI 초안', kinds: COMPOSED_DRAFT.kinds, markdown: COMPOSED_DRAFT.markdown },
  { name: '줄 끝이 CRLF 인 글', kinds: DRAFT_KINDS, markdown: draft.replace(/\n/g, '\r\n') },
  { name: '줄 끝이 CR 인 글', kinds: DRAFT_KINDS, markdown: draft.replace(/\n/g, '\r') },
  {
    name: '여러 줄로 쓴 기울임 근거',
    kinds: ['hero', 'feature'],
    markdown: '# T\r### F\r*[read\rmore](/guide)*',
  },
  {
    name: '전각 공백이 있는 글',
    kinds: ['hero', 'feature', 'points', 'folded'],
    markdown: `# 결\u3000**한 올**

### 헤드\u3000 **길이**
\u3000들여쓴 글

## 좋은 점
- **소재**\u3000스테인리스
- **색**: \u3000검정
- **무게** 가벼움\u3000

## 질문
**Q. 하나?**
\u3000답
`,
  },
  {
    name: '다르게 읽히는 구역에 사진 3장이 있는 글',
    kinds: ['hero', 'plain', 'folded'],
    markdown: `# 제목

## 사용 시 주의사항
**Q. 둘?**
2. 둘째 답

${photo(1)}
${photo(2)}
${photo(3)}

끝

## 뒤
글
`,
  },
  {
    name: '질문 바로 아래 줄이 해시태그인 글',
    kinds: ['hero', 'plain', 'plain', 'folded'],
    markdown: `# T

## FAQ
**Q. Tags?**
#a\u3000#b #c

## 태그
**Q. 태그?**
#a<b> #b #c

## 뒤
글 #42
`,
  },
  {
    name: '인용과 목록 안에 해시태그가 있는 글',
    kinds: ['hero', 'plain', 'folded'],
    markdown: `# T
> #a\u3000#b #c

## 목록
- #a\u3000#b #c

- 글
`,
  },
  {
    name: '마지막 해시태그 문단에 사진이 있는 글',
    kinds: ['hero', 'section', 'plain', 'folded'],
    markdown: `# T
## A
one
## B
### color
two

#a #b #c :product-image{fileId="018f70fb-8a0f-7d44-9f1b-4d6f563a0001"}`,
  },
  {
    name: '마지막 해시태그 문단에 깨진 사진이 있는 글',
    kinds: ['hero', 'plain', 'folded'],
    markdown: `# T
## A
one
## B
### color
two

#a #b #c :product-image{fileId="x"}`,
  },
  {
    name: '질문의 답에 깨진 사진이 있는 글',
    kinds: ['hero', 'plain', 'folded'],
    markdown: `# T

## 질문
**Q. 되나요?**
A. 네 :product-image{fileId="x"} 돼요

## 뒤
글
`,
  },
  {
    name: '해시태그 줄 바로 뒤에 깨진 사진이 있는 글',
    kinds: ['hero', 'plain', 'folded'],
    markdown: `# T
## A
one
## B
two

#a #b #c

::product-image{fileId="x"}`,
  },
  {
    name: '붙여 쓴 목록의 해시태그와 작은따옴표가 있는 해시태그 줄',
    kinds: ['hero', 'points', 'folded', 'plain'],
    markdown: `# T

## A
- #a #b #c
- text

## B
one

#men's #b #c
`,
  },
  {
    name: '글과 사진이 번갈아 나오는 글',
    kinds: ['hero', 'feature', 'steps'],
    markdown: `# **가벼운** 브러쉬

### 헤드
${photo(1)}

앞글

*근거*

${photo(2)}

뒷글

- 하나
- 둘

${photo(3)}
${photo(4)}
${photo(5)}

## 사용 방법
${photo(6)}

먼저 읽어 주세요.

1. 대요.

${photo(7)}

2. 빗어요.

${photo(8)}
`,
  },
  {
    name: '사진이 글보다 먼저 나오는 글',
    kinds: ['hero', 'feature', 'steps'],
    markdown: `# 브러쉬

### 헤드
${photo(1)}

뒤에 오는 글

## 사용 방법
${photo(2)}

1. 대요.
2. 빗어요.

${photo(3)}
${photo(4)}
`,
  },
  {
    name: '잘라 내면 다르게 읽히는 질문',
    kinds: ['hero', 'plain', 'plain', 'folded', 'folded'],
    markdown: `# 제목

## 질문
**Q. Instructions?**
[manual]: https://example.com

## 번호
**Q. 둘?**
2. 둘째 답

## 표
**Q. 표?**
| 가
- 나

## 그다음
글
`,
  },
  {
    name: '표와 인용과 겹친 목록이 있는 글',
    kinds: ['hero', 'plain', 'plain', 'plain', 'feature', 'steps', 'plain', 'plain', 'folded', 'folded'],
    markdown: `# 색소 1 # 2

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

### 4. 메일은 a@example.com
www.example.com 을 봐 주세요.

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
`,
  },
];

export const UNCHANGED_FIXTURES: { name: string; markdown: string }[] = [
  {
    name: '제목 없이 시작하는 글',
    markdown: '안녕하세요.\n\n## 소개\n- 하나\n- 둘\n\n## 사용 시 주의사항\n- 셋',
  },
  {
    name: '표와 해시태그',
    markdown:
      '## 규격\n| 가 | 나 |\n| --- | --- |\n| 다 | 라 |\n\n[링크](https://a.example) <b>굵게</b>\n\n#가 #나 #다',
  },
  {
    name: '사진과 질문과 깨진 사진',
    markdown: `${photo(1, '')}\n\n**Q. 되나요?**\nA. 네.\n\n::product-image{fileId="x"}\n\n# 뒤에 오는 제목`,
  },
  {
    name: '밑줄로 쓴 제목',
    markdown: '제목이에요\n===\n\n## 소개\n글이에요.\n\n### 특징\n- 하나',
  },
  {
    name: '밑줄로 쓴 해시태그 제목',
    markdown: '#제목이에요\n===\n\n## 소개\n글이에요.',
  },
];

const FIRST_FILE = '018f70fb-8a0f-7d44-9f1b-4d6f563a0001';
const FIRST_PHOTO = { fileId: FIRST_FILE, alt: '사진 1' };
const FIRST_ADDRESS = `https://file.almondyoung.com/files/public/${FIRST_FILE}`;
const LEAD: DescriptionBlock = { kind: 'gallery', images: [FIRST_PHOTO] };

export const PRIMARY_FIXTURES: { name: string; markdown: string; blocks: DescriptionBlock[]; shown: number }[] = [
  {
    name: '화면이 그리지 않는 이름의 표시는 대표 사진으로 치지 않는다',
    markdown: `::photo{fileId="${FIRST_FILE}"}\n\n글`,
    blocks: [LEAD, { kind: 'plain', markdown: `::photo{fileId="${FIRST_FILE}"}\n\n글` }],
    shown: 1,
  },
  {
    name: '화면이 막는 주소는 대표 사진으로 치지 않는다',
    markdown: `![](ftp://file.almondyoung.com/${FIRST_FILE})\n\n글`,
    blocks: [LEAD, { kind: 'plain', markdown: `![](ftp://file.almondyoung.com/${FIRST_FILE})\n\n글` }],
    shown: 1,
  },
  {
    name: '같은 사진의 주소에 물음표나 샵이 붙어도 한 번만 그린다',
    markdown: `![사진 1](${FIRST_ADDRESS}?w=800#top)\n\n글`,
    blocks: [LEAD, { kind: 'plain', markdown: '\n\n글' }],
    shown: 1,
  },
  {
    name: '제목 없는 글의 인용 소개 다음에 있는 대표 사진을 맨 위로 옮긴다',
    markdown: `> 소개 하나\n> 소개 둘\n\n${photo(1)}\n\n끝`,
    blocks: [LEAD, { kind: 'plain', markdown: '> 소개 하나\n> 소개 둘\n\n\n\n끝' }],
    shown: 1,
  },
  {
    name: '제목 있는 글의 여러 줄 인용 다음에 있는 대표 사진을 맨 위로 옮긴다',
    markdown: `# 제목\n> 소개 하나\n> 소개 둘\n\n${photo(1)}\n\n끝`,
    blocks: [
      { kind: 'hero', title: '제목', emphasis: null, hook: null, image: FIRST_PHOTO },
      { kind: 'plain', markdown: '> 소개 하나\n> 소개 둘\n\n\n\n끝' },
    ],
    shown: 1,
  },
  {
    name: '사진과 같은 문단에 글이 있으면 글을 그대로 둔다',
    markdown: `> 소개\n\n![병](${FIRST_ADDRESS}) 사진 옆 글`,
    blocks: [LEAD, { kind: 'plain', markdown: `> 소개\n\n![병](${FIRST_ADDRESS}) 사진 옆 글` }],
    shown: 2,
  },
  {
    name: '앞뒤 글과 붙여 쓴 사진을 빼도 인용과 글이 합쳐지지 않는다',
    markdown: `> 소개\n${photo(1)}\n끝`,
    blocks: [LEAD, { kind: 'plain', markdown: '> 소개\n\n끝' }],
    shown: 1,
  },
  {
    name: '소개 다음에 글이 있으면 뒤의 사진도 그 자리에 남긴다',
    markdown: `> 소개\n\n글\n\n${photo(1)}`,
    blocks: [LEAD, { kind: 'plain', markdown: `> 소개\n\n글\n\n${photo(1)}` }],
    shown: 2,
  },
  {
    name: '참조로 넣은 사진은 그 자리에 두고 대표 사진을 맨 위에 더한다',
    markdown: `![병][a]\n\n글\n\n[a]: ${FIRST_ADDRESS}`,
    blocks: [LEAD, { kind: 'plain', markdown: `![병][a]\n\n글\n\n[a]: ${FIRST_ADDRESS}` }],
    shown: 2,
  },
  {
    name: '화면이 그리지 않는 묶음 안의 사진은 대표 사진으로 치지 않는다',
    markdown: `:::product-image\n![](${FIRST_ADDRESS})\n:::\n\n글`,
    blocks: [LEAD, { kind: 'plain', markdown: `:::product-image\n![](${FIRST_ADDRESS})\n:::\n\n글` }],
    shown: 1,
  },
  {
    name: '설명말이 붙은 사진은 설명말째 그 자리에 둔다',
    markdown: `![](${FIRST_ADDRESS} "앞면")\n\n글`,
    blocks: [LEAD, { kind: 'plain', markdown: `![](${FIRST_ADDRESS} "앞면")\n\n글` }],
    shown: 2,
  },
  {
    name: '인용 다음의 링크가 걸린 사진은 링크째 그 자리에 둔다',
    markdown: `> 소개\n\n[![](${FIRST_ADDRESS})](https://a.example)\n\n끝`,
    blocks: [LEAD, { kind: 'plain', markdown: `> 소개\n\n[![](${FIRST_ADDRESS})](https://a.example)\n\n끝` }],
    shown: 2,
  },
];
