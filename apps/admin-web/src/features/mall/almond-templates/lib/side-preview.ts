import { storefrontOrigin } from '../publish-page/preview-message';

export const SIDE_READY = 'almond-side-preview:ready';
export const SIDE_DESIGN = 'almond-side-preview:design';
export const SIDE_DRAWN = 'almond-side-preview:drawn';
export const SIDE_FAILED = 'almond-side-preview:failed';

export type SideSignal =
  | typeof SIDE_READY
  | typeof SIDE_DRAWN
  | typeof SIDE_FAILED;

const isSignal = (value: unknown): value is SideSignal =>
  value === SIDE_READY || value === SIDE_DRAWN || value === SIDE_FAILED;

export function backPreviewUrl(
  storefrontUrl: string,
  country: string
): string | null {
  const base = storefrontUrl.replace(/\/+$/, '');
  if (!storefrontOrigin(base)) return null;

  return `${base}/${country}/almond-template-back`;
}

// 뒷면을 그리는 프레임이, 스토어프론트 출처로 보낸 신호만 믿는다
export function readSideSignal(
  event: { origin: string; data: unknown; source: unknown },
  allowedOrigin: string | null,
  frameWindow: unknown
): SideSignal | null {
  if (!allowedOrigin || event.origin !== allowedOrigin) return null;
  if (!frameWindow || event.source !== frameWindow) return null;

  const { data } = event;
  if (typeof data !== 'object' || data === null || !('type' in data))
    return null;

  return isSignal(data.type) ? data.type : null;
}
