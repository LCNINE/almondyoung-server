import { anchoredSource } from './source-anchor';

const SOURCE = `
@UseGuards(ClassGuard)
export class ThingController {
  constructor(private readonly things: Things) {}

  @UseGuards(MethodGuard)
  async find(userId: string) {
    return this.things.where(eq(things.userId, userId));
  }

  async list() {
    return this.things.all();
  }
}

export function parseThing(input: string) {
  return input.trim();
}
`;

describe('anchoredSource', () => {
  it('위쪽에 코드가 얼마나 들어와도 같은 메서드를 찾는다', () => {
    const shifted = SOURCE.replace(
      '  @UseGuards(MethodGuard)',
      `  async added() {\n${'    noop();\n'.repeat(50)}  }\n\n  @UseGuards(MethodGuard)`,
    );

    expect(anchoredSource(shifted, 'ThingController.find')).toBe(anchoredSource(SOURCE, 'ThingController.find'));
  });

  it('메서드는 데코레이터까지 담고 옆 메서드는 담지 않는다', () => {
    expect(anchoredSource(SOURCE, 'ThingController.find')).toContain('@UseGuards(MethodGuard)');
    expect(anchoredSource(SOURCE, 'ThingController.list')).not.toContain('things.userId');
  });

  it('클래스만 가리키면 메서드에 남은 코드가 대신 걸리지 않는다', () => {
    const text = anchoredSource(SOURCE, 'ThingController');

    expect(text).toContain('@UseGuards(ClassGuard)');
    expect(text).not.toContain('@UseGuards(MethodGuard)');
  });

  it('최상위 함수도 가리킨다', () => {
    expect(anchoredSource(SOURCE, 'parseThing')).toContain('input.trim()');
  });

  it('없는 이름은 null 이다', () => {
    expect(anchoredSource(SOURCE, 'ThingController.gone')).toBeNull();
    expect(anchoredSource(SOURCE, 'Gone')).toBeNull();
  });
});
