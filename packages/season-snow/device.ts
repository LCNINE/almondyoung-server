type DeviceSignals = {
  reducedMotion: boolean;
  saveData?: boolean;
  effectiveType?: string;
  deviceMemory?: number;
};

type NavigatorWithHints = Navigator & {
  connection?: { saveData?: boolean; effectiveType?: string };
  deviceMemory?: number;
};

const MIN_FPS = 40;

/** 사파리는 네트워크·메모리 값을 주지 않는다. 그런 기기는 그린 뒤 isSlowRendering 이 거른다. */
export function isLowEnd({ reducedMotion, saveData, effectiveType, deviceMemory }: DeviceSignals): boolean {
  return (
    reducedMotion ||
    saveData === true ||
    /2g|3g/.test(effectiveType ?? '') ||
    (deviceMemory !== undefined && deviceMemory <= 2)
  );
}

export function isLowEndDevice(): boolean {
  const { connection, deviceMemory }: NavigatorWithHints = navigator;

  return isLowEnd({
    reducedMotion: window.matchMedia('(prefers-reduced-motion: reduce)').matches,
    saveData: connection?.saveData,
    effectiveType: connection?.effectiveType,
    deviceMemory,
  });
}

/** 중앙값으로 본다. 페이지가 열리며 한두 번 멈칫한 것으로 끄지 않기 위해서다. */
export function isSlowRendering(frameMs: number[]): boolean {
  const sorted = [...frameMs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)] ?? 0;

  return median > 1000 / MIN_FPS;
}
