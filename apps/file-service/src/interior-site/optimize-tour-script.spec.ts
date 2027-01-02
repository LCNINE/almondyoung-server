import { runInNewContext } from 'node:vm';
import { optimizeTourScript } from './optimize-tour-script';

const HEADER = '/* Original tour, Three.js and its loaders, bundled for opening index.html. */';
const OPTIONS = '{canvas:null,antialias:!0,alpha:!1,powerPreference:"high-performance"}';
const RATIOS = [
  'Math.min(devicePixelRatio,2,Math.max(1,Math.sqrt(4e6/(innerWidth*innerHeight))))',
  'Math.min(Math.max(devicePixelRatio,innerWidth>=800?1.3:1),2,Math.max(1,Math.sqrt(34e5/(innerWidth*innerHeight))))',
  'Math.min(moving?devicePixelRatio*.84:devicePixelRatio,moving?1.15:1.8,Math.sqrt(budget/(innerWidth*innerHeight)))',
  'state.moving?Math.min(dpr*.88,1.2,Math.sqrt(94e4/(width*height))):Math.min(dpr,touch?1.65:1.85,Math.sqrt(3e6/(width*height)))',
];

function context(mobile = true, moving = false, width = 390, height = 844) {
  return {
    devicePixelRatio: 3,
    window: { devicePixelRatio: 3 },
    innerWidth: width,
    innerHeight: height,
    width,
    height,
    dpr: 3,
    touch: mobile,
    moving,
    state: { moving },
    budget: moving ? 860000 : 2600000,
    matchMedia: () => ({ matches: mobile }),
  };
}

function evaluate(ratio: string, mobile: boolean, moving: boolean, width = 390, height = 844) {
  const source = `${HEADER}\n({ratio:${ratio},options:${OPTIONS}})`;

  return runInNewContext(optimizeTourScript(source), context(mobile, moving, width, height));
}

describe('optimizeTourScript', () => {
  it.each(RATIOS)('모바일은 이동 전후 같은 해상도를 쓰고 안티앨리어싱을 유지한다: %s', (ratio) => {
    const idle = evaluate(ratio, true, false);
    const moving = evaluate(ratio, true, true);

    expect(idle.ratio).toBe(1.15);
    expect(moving.ratio).toBe(idle.ratio);
    expect(idle.options.antialias).toBe(true);
  });

  it.each(RATIOS)('데스크톱 계산과 안티앨리어싱은 유지한다: %s', (ratio) => {
    for (const moving of [false, true]) {
      expect(evaluate(ratio, false, moving).ratio).toBe(runInNewContext(ratio, context(false, moving)));
      expect(evaluate(ratio, false, moving).options.antialias).toBe(true);
    }
  });

  it('큰 터치 화면에서도 86만 픽셀 예산을 지킨다', () => {
    const { ratio } = evaluate(RATIOS[0], true, false, 1440, 2560);

    expect(Math.floor(1440 * ratio) * Math.floor(2560 * ratio)).toBeLessThanOrEqual(860000);
  });

  it.each(['.', '?.'])('이동을 반복해도 버퍼는 한 번만 만들고 화면 회전에는 다시 만든다: %s', (access) => {
    const renderer = {
      domElement: { width: 0, height: 0 },
      setDrawingBufferSize: jest.fn(function (width: number, height: number, ratio: number) {
        renderer.domElement.width = Math.floor(width * ratio);
        renderer.domElement.height = Math.floor(height * ratio);
      }),
    };
    const source = optimizeTourScript(
      `${HEADER}\nconst options=${OPTIONS};let ratio=${RATIOS[2]};renderer${access}setDrawingBufferSize(innerWidth,innerHeight,ratio);`,
    );

    for (let i = 0; i < 16; i++) {
      runInNewContext(source, { ...context(true, i % 2 === 0), renderer });
    }

    expect(renderer.setDrawingBufferSize).toHaveBeenCalledTimes(1);

    runInNewContext(source, { ...context(true, false, 844, 390), renderer });

    expect(renderer.setDrawingBufferSize).toHaveBeenCalledTimes(2);
    expect(renderer.domElement).toEqual({ width: 970, height: 448 });
  });

  it('선택적 renderer 호출은 초기화 전에도 안전하다', () => {
    const source = `${HEADER}\nconst options=${OPTIONS};let ratio=${RATIOS[0]};renderer?.setDrawingBufferSize(innerWidth,innerHeight,ratio);`;

    expect(() => runInNewContext(optimizeTourScript(source), { ...context(), renderer: undefined })).not.toThrow();
  });

  it('다른 사이트, 알 수 없는 번들, 중복된 설정은 그대로 둔다', () => {
    for (const source of [
      `const ratio=${RATIOS[0]};const options=${OPTIONS};`,
      `${HEADER}\nconst ratio=2;const options=${OPTIONS};`,
      `${HEADER}\nconst ratio=${RATIOS[0]};`,
      `${HEADER}\nconst a=${RATIOS[0]},b=${RATIOS[1]};const options=${OPTIONS};`,
    ]) {
      expect(optimizeTourScript(source)).toBe(source);
    }
  });

  it('이미 최적화한 파일을 재처리해도 변하지 않는다', () => {
    const source = optimizeTourScript(`${HEADER}\nconst ratio=${RATIOS[0]};const options=${OPTIONS};`);

    expect(optimizeTourScript(source)).toBe(source);
  });
});
