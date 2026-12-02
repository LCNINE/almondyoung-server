import * as bwipjs from 'bwip-js';
import { planCode128 } from './code128';
import { DOTS_PER_MM, mmToDots, setBit, type BarcodePlacement, type MonoBitmap } from './label-model';

// 자리별 막대 다섯 개의 굵기(W 넓음, N 좁음).
const ITF_DIGITS = ['NNWWN', 'WNNNW', 'NWNNW', 'WWNNN', 'NNWNW', 'WNWNN', 'NWWNN', 'NNNWW', 'WNNWN', 'NWNWN'] as const;

function itfWidths(b: BarcodePlacement): number[] {
  if (!/^(?:\d\d)+$/.test(b.data)) throw new Error(`ITF needs an even number of digits: "${b.data}"`);

  const narrow = b.moduleDots;
  const wide = Math.ceil(narrow * (b.wideRatio ?? 2.5));
  const widths = [narrow, narrow, narrow, narrow];
  for (let i = 0; i < b.data.length; i += 2) {
    const bars = ITF_DIGITS[Number(b.data[i])];
    const spaces = ITF_DIGITS[Number(b.data[i + 1])];
    for (let k = 0; k < 5; k++) {
      widths.push(bars[k] === 'W' ? wide : narrow, spaces[k] === 'W' ? wide : narrow);
    }
  }
  widths.push(wide, narrow, narrow);

  return widths;
}

const START_B = 104;
const START_C = 105;
const CODE_B = 100;
const CODE_C = 99;

/** ZPL `^BC` 모드 N invocation → Code128 코드워드(그 뒤 문자 집합). `>0` 은 집합 B 의 리터럴 '>'. */
const INVOCATIONS: Record<string, { word: number; mode?: 'B' | 'C' }> = {
  '>;': { word: START_C, mode: 'C' },
  '>:': { word: START_B, mode: 'B' },
  '>5': { word: CODE_C, mode: 'C' },
  '>6': { word: CODE_B, mode: 'B' },
  '>0': { word: '>'.charCodeAt(0) - 32 },
};

/** `planCode128` 의 ZPL invocation 문자열을 bwip-js raw 코드워드(`^NNN`)로 옮긴다. 체크·종료는 bwip-js 가 붙인다. */
function rawCodewords(zplData: string): string {
  const words: number[] = [];
  let mode: 'B' | 'C' = 'B';
  for (let i = 0; i < zplData.length; ) {
    const pair = zplData.slice(i, i + 2);
    const invocation = INVOCATIONS[pair];
    if (invocation) {
      words.push(invocation.word);
      mode = invocation.mode ?? mode;
      i += 2;
    } else if (mode === 'C') {
      words.push(Number(pair));
      i += 2;
    } else {
      words.push(zplData.charCodeAt(i) - 32);
      i += 1;
    }
  }
  return words.map((w) => `^${String(w).padStart(3, '0')}`).join('');
}

function code128Widths(b: BarcodePlacement): number[] {
  if (!b.data || /[\^~]/.test(b.data)) {
    throw new Error(`CODE128 data is empty or contains ZPL control characters: "${b.data}"`);
  }
  const plan = planCode128(b.data);
  if (!plan) throw new Error(`${b.kind} data is not encodable: "${b.data}"`);

  // OPTIMAL 은 ZPL 이 프린터에 지시하는 것과 같은 코드워드로 그린다 — bwip-js 자동 부호화는 시작 집합을 달리 골라
  // 막대가 프린터 출력과 달라질 수 있다(예: «1234A»).
  const text = b.kind === 'CODE128_OPTIMAL' ? rawCodewords(plan.zplData) : b.data;
  const [symbol] = bwipjs.raw('code128', text, b.kind === 'CODE128_OPTIMAL' ? 'raw' : '');
  if (!('sbs' in symbol)) throw new Error(`${b.kind} produced no bars: "${b.data}"`);
  const modules = symbol.sbs.reduce((total, n) => total + n, 0);
  if (b.kind === 'CODE128_OPTIMAL' && modules !== plan.modules) {
    throw new Error(`CODE128_OPTIMAL width mismatch: ${modules} modules, planned ${plan.modules}`);
  }

  return symbol.sbs.map((n) => n * b.moduleDots);
}

/** 막대와 공백의 폭(dot). 막대부터 번갈아 온다. */
export function barWidths(b: BarcodePlacement): number[] {
  return b.kind === 'ITF' ? itfWidths(b) : code128Widths(b);
}

/** 템플릿 방향(회전 전) 비트맵에 막대를 그린다. `dotsPerMm` 은 비트맵 해상도 — 바코드는 이미 그 해상도로 옮겨 와야 한다. */
export function drawBarcode(bitmap: MonoBitmap, b: BarcodePlacement, dotsPerMm: number = DOTS_PER_MM): void {
  const widths = barWidths(b);
  const total = widths.reduce((sum, w) => sum + w, 0);
  const left = mmToDots(b.xMm, dotsPerMm);
  const top = mmToDots(b.yMm, dotsPerMm);
  const bottom = top + mmToDots(b.heightMm, dotsPerMm);
  if (left < 0 || top < 0 || left + total > bitmap.widthDots || bottom > bitmap.heightDots) {
    throw new Error(
      `barcode ${b.kind} is outside the label: x=${left} y=${top} w=${total} on ${bitmap.widthDots}×${bitmap.heightDots}`,
    );
  }

  let x = left;
  widths.forEach((width, i) => {
    if (i % 2 === 0) {
      for (let dx = 0; dx < width; dx++) {
        for (let y = top; y < bottom; y++) setBit(bitmap, x + dx, y);
      }
    }
    x += width;
  });
}
