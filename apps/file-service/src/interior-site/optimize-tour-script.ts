const BUNDLE_HEADER = '/* Original tour, Three.js and its loaders, bundled for opening index.html. */';
const MOBILE_MARK = '/* AY mobile rendering v1 */';
const MOBILE_QUERY = 'matchMedia("(pointer: coarse)").matches';
const ANTIALIAS = 'antialias:!0,alpha:!1,powerPreference:"high-performance"';

const VIEWPORT_RATIOS = [
  /Math\.min\(devicePixelRatio,2,Math\.max\(1,Math\.sqrt\(4e6\/\(innerWidth\*innerHeight\)\)\)\)/g,
  /Math\.min\(Math\.max\(devicePixelRatio,innerWidth>=800\?1\.3:1\),2,Math\.max\(1,Math\.sqrt\(34e5\/\(innerWidth\*innerHeight\)\)\)\)/g,
  /Math\.min\(([$\w]+)\?devicePixelRatio\*\.84:devicePixelRatio,\1\?1\.15:1\.8,Math\.sqrt\([$\w]+\/\(innerWidth\*innerHeight\)\)\)/g,
];
const ELEMENT_RATIO =
  /[$\w]+\.moving\?Math\.min\(([$\w]+)\*\.88,1\.2,Math\.sqrt\(94e4\/\(([$\w]+)\*([$\w]+)\)\)\):Math\.min\(\1,[$\w]+\?1\.65:1\.85,Math\.sqrt\(3e6\/\(\2\*\3\)\)\)/g;
const DRAWING_BUFFER = /([$\w]+)(?:\.|\?\.)setDrawingBufferSize\(innerWidth,innerHeight,([$\w]+)\)/g;

function mobileRatio(original: string, width: string, height: string): string {
  return `(${MOBILE_QUERY}?Math.min(window.devicePixelRatio||1,1.15,Math.sqrt(860000/(${width}*${height}))):(${original}))`;
}

// shortcut: 알려진 오프라인 투어 번들만 수정한다. 내보내기 형식이 바뀌면 패턴과 실제 번들 검증을 함께 갱신한다.
export function optimizeTourScript(source: string): string {
  if (!source.startsWith(BUNDLE_HEADER) || source.includes(MOBILE_MARK)) return source;

  let ratioCount = 0;
  let optimized = source;

  for (const pattern of VIEWPORT_RATIOS) {
    optimized = optimized.replace(pattern, (original) => {
      ratioCount++;

      return mobileRatio(original, 'innerWidth', 'innerHeight');
    });
  }

  optimized = optimized.replace(ELEMENT_RATIO, (original, _ratio: string, width: string, height: string) => {
    ratioCount++;

    return mobileRatio(original, width, height);
  });

  if (ratioCount !== 1 || source.split(ANTIALIAS).length !== 2) return source;

  optimized = optimized.replace(DRAWING_BUFFER, (_original, renderer: string, ratio: string) => {
    // 같은 크기의 canvas 재설정도 그래픽 버퍼를 비우므로 이동 시작/종료 시 건너뛴다.
    const changed =
      `${renderer}.domElement.width!==Math.floor(innerWidth*${ratio})||` +
      `${renderer}.domElement.height!==Math.floor(innerHeight*${ratio})`;

    return `(${renderer}&&(!${MOBILE_QUERY}||${changed})?${renderer}.setDrawingBufferSize(innerWidth,innerHeight,${ratio}):void 0)`;
  });

  return `${BUNDLE_HEADER}\n${MOBILE_MARK}${optimized.slice(BUNDLE_HEADER.length)}`;
}
