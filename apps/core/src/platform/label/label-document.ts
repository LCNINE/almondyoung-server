import { drawBarcode } from './barcode-bars';
import { encodeBmp } from './bmp-encoder';
import {
  DOTS_PER_MM,
  mmToDots,
  PRINTER_MAX_WIDTH_MM,
  type LabelRotation,
  type LabelSpec,
  type MonoBitmap,
} from './label-model';
import type { SvgRasterizer } from './svg-rasterizer';
import { encodeZpl, rotateClockwise } from './zpl-encoder';

/**
 * 여러 쪽 라벨을 프린터로 보낼 한 문자열로 만든다(#913 품목 줄 스펙 §6). 쪽마다 ^XA…^XZ 하나 —
 * warehouse-app 은 이 문자열을 통째로 print_raw 하므로 쪽을 몰라도 된다. 매니저와 현장 키트가 같이 쓴다.
 */
export function encodeLabelPages(pages: readonly LabelSpec[], rasterizer: SvgRasterizer, compress: boolean): string {
  if (pages.length === 0) throw new Error('label has no pages');
  return pages
    .map((spec) =>
      encodeZpl(rasterizer.rasterize(spec.svg, mmToDots(spec.widthMm)), spec.barcodes, {
        compress,
        rotation: spec.rotation,
      }),
    )
    .join('\n');
}

/**
 * 라벨 묶음을 장수와 함께 한 문자열로 만든다(#1281). 쪽마다 ^XA…^XZ 하나, 장수는 ^PQ 로 낸다.
 * `encodeLabelPages` 와 달리 빈 입력은 던지지 않고 ''(그릴 것이 없음)를 돌려준다.
 */
export function encodeLabelRuns(
  runs: readonly { spec: LabelSpec; copies: number }[],
  rasterizer: SvgRasterizer,
  compress: boolean,
  dotsPerMm: number = DOTS_PER_MM,
  cutAfterCopies: boolean = false,
): string {
  return runs
    .map(({ spec, copies }) =>
      encodeZpl(rasterizer.rasterize(spec.svg, mmToDots(spec.widthMm, dotsPerMm)), spec.barcodes, {
        compress,
        rotation: spec.rotation,
        copies,
        dotsPerMm,
        cutAfterCopies,
      }),
    )
    .join('\n');
}

function rotate(bitmap: MonoBitmap, rotation: LabelRotation): MonoBitmap {
  if (rotation === 0) return bitmap;
  const at90 = rotateClockwise(bitmap);

  return rotation === 90 ? at90 : rotateClockwise(rotateClockwise(at90));
}

/** 윈도우 드라이버 인쇄용. 쪽마다 바코드까지 그린 BMP 하나를 base64 한 줄로 적는다. */
export function encodeLabelImages(pages: readonly LabelSpec[], rasterizer: SvgRasterizer): string {
  if (pages.length === 0) throw new Error('label has no pages');

  return pages
    .map((spec) => {
      const drawn = rasterizer.rasterize(spec.svg, mmToDots(spec.widthMm));
      spec.barcodes.forEach((barcode) => drawBarcode(drawn, barcode));
      const printed = rotate(drawn, spec.rotation);
      const maxDots = mmToDots(PRINTER_MAX_WIDTH_MM);
      if (printed.widthDots > maxDots) {
        throw new Error(
          `label is ${printed.widthDots} dots wide as fed (rotation ${spec.rotation}), printer max is ${maxDots}`,
        );
      }

      return encodeBmp(printed).toString('base64');
    })
    .join('\n');
}
