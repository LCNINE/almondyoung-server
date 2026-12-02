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

function code128Widths(b: BarcodePlacement): number[] {
  if (!b.data || /[\^~]/.test(b.data)) {
    throw new Error(`CODE128 data is empty or contains ZPL control characters: "${b.data}"`);
  }
  const plan = planCode128(b.data);
  if (!plan) throw new Error(`${b.kind} data is not encodable: "${b.data}"`);

  const [symbol] = bwipjs.raw('code128', b.data, '');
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
