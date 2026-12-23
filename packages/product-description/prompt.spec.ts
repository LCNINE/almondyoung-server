import {
  DEFAULT_PRODUCT_DESCRIPTION_PROMPT,
  EXTRACT_PROMPT,
  NO_SPEC_TABLE_RULE,
  SOURCE_RULES,
  buildSystemPrompt,
} from './prompt';

describe('buildSystemPrompt', () => {
  it('어드민이 저장한 프롬프트를 앞에 둔다', () => {
    expect(buildSystemPrompt('커스텀 프롬프트').startsWith('커스텀 프롬프트')).toBe(true);
  });

  // 이 규칙이 빠지면 사진이 글과 떨어져 뒤에 모인다 — 편집 내용과 무관하게 항상 붙어야 한다.
  it('어드민이 이미지 규칙을 지운 프롬프트를 저장해도 규칙이 붙는다', () => {
    expect(buildSystemPrompt('이미지 얘기는 한 줄도 없는 프롬프트')).toContain(SOURCE_RULES);
  });

  it('빈 프롬프트여도 규칙은 붙는다', () => {
    expect(buildSystemPrompt('   ')).toContain(SOURCE_RULES);
  });

  it('기본 프롬프트에도 규칙이 붙는다', () => {
    const result = buildSystemPrompt(DEFAULT_PRODUCT_DESCRIPTION_PROMPT);
    expect(result).toContain(SOURCE_RULES);
    expect(result).toContain('아몬드영');
  });

  it('규칙이 구역마다 근거 번호를 적게 하고, 사진은 넣지 못하게 한다', () => {
    expect(SOURCE_RULES).toContain('[[src-1,src-3]]');
    expect(SOURCE_RULES).toContain('사진을 직접 넣지 않습니다');
  });

  it.each([EXTRACT_PROMPT, DEFAULT_PRODUCT_DESCRIPTION_PROMPT, SOURCE_RULES])(
    '고른 순서를 무시하라는 문장이 없다 (%#)',
    (prompt) => {
      expect(prompt).not.toMatch(/순서는 정렬된 것이 아닙니다|순서가 아니라|대표 이미지라는 뜻이 아닙니다/);
    },
  );

  it('기본 양식은 해시태그를 본문에 쓰게 하지 않는다', () => {
    expect(DEFAULT_PRODUCT_DESCRIPTION_PROMPT).not.toContain('해시태그');
  });

  // 스펙은 상품정보 칸이 정본이다. 양식 관리에서 만든 양식이 스펙 표를 시켜도 본문엔 쓰지 않게 한다.
  it('어떤 양식이어도 본문 스펙 표 금지 규칙이 붙는다', () => {
    expect(buildSystemPrompt('## 상세 스펙 표를 꼭 쓰세요')).toContain(NO_SPEC_TABLE_RULE);
  });

  it('기본 양식에는 상세 스펙 섹션이 없다', () => {
    expect(DEFAULT_PRODUCT_DESCRIPTION_PROMPT).not.toContain('## 상세 스펙');
  });
});

it('같은 내용이 보이는 사진 번호를 모두 적게 한다', () => {
  expect(EXTRACT_PROMPT).toContain('빠짐없이');
  expect(EXTRACT_PROMPT).toContain('똑같은 사진도');
});
