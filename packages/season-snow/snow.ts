import { isSlowRendering } from './device';
import {
  COLUMN_WIDTH,
  createPile,
  flakeCount,
  pileRatio,
  SNOW_FILL_SECONDS,
  type SnowIntensity,
  type SnowPile,
} from './model';

/** 눈이 쌓이는 곳. 좌표는 캔버스 왼쪽 위 기준 px */
export type SnowSurface = { x: number; y: number; width: number; depth: number };

export type SnowScene = {
  width: number;
  height: number;
  surfaces: SnowSurface[];
  logo?: { x: number; y: number; width: number };
};

export type SnowOptions = {
  intensity: SnowIntensity;
  /** 로고 글자 위에 얹을 눈 그림(snow-caps.webp) 주소 */
  capsUrl: string;
  /** 이미 쌓인 정도(0~1). 페이지를 옮겨도 이어서 쌓이게 한다 */
  progress?: number;
  /** 넘기면 화면이 버벅일 때 효과를 끄고 부른다. 넘기지 않으면 느려도 계속 보여 준다 */
  onSlowDevice?: () => void;
};

export type SnowHandle = {
  setScene: (scene: SnowScene) => void;
  setIntensity: (intensity: SnowIntensity) => void;
  pause: () => void;
  resume: () => void;
  stop: () => void;
  progress: () => number;
};

type Flake = {
  depth: number;
  sprite: number;
  x: number;
  y: number;
  width: number;
  stretch: number;
  opacity: number;
  speed: number;
  phase: number;
  phaseSpeed: number;
  tilt: number;
  spin: number;
};

type Drift = SnowSurface & { pile: SnowPile };

const LOGO_SOURCE_WIDTH = 512;
const CAP_HEIGHT = 26;
/** 원본 로고(512px)에서 눈 그림의 밑변이 닿는 높이 */
const CAP_BASELINE = 23;

/** snow-caps.webp 안의 눈 조각. row 는 줄, from~to 는 쌓이는 구간 */
const CAPS = [
  { row: 0, x: 38, width: 25, from: 0, to: 0.3 },
  { row: 0, x: 463, width: 34, from: 0.08, to: 0.38 },
  { row: 0, x: 313, width: 23, from: 0.16, to: 0.46 },
  { row: 1, x: 107, width: 56, from: 0.4, to: 0.75 },
  { row: 1, x: 37, width: 28, from: 0.5, to: 0.8 },
  { row: 1, x: 311, width: 55, from: 0.55, to: 0.9 },
  { row: 1, x: 242, width: 40, from: 0.62, to: 0.95 },
  { row: 1, x: 459, width: 40, from: 0.66, to: 1 },
];

const SPRITE_SIZE = 64;
const SPRITE_COUNT = 10;
const WARMUP_FRAMES = 20;
const MEASURED_FRAMES = 90;
/** 쌓인 눈은 천천히 변하므로 매 프레임이 아니라 이 간격으로만 다시 그린다 */
const DRIFT_REDRAW_MS = 120;

/** 작은 덩어리 몇 개가 뭉친 불규칙한 눈송이 */
function createSprite(): HTMLCanvasElement {
  const canvas = document.createElement('canvas');
  canvas.width = SPRITE_SIZE;
  canvas.height = SPRITE_SIZE;

  const context = canvas.getContext('2d');
  if (!context) return canvas;

  const clumps = 4 + Math.floor(Math.random() * 3);

  for (let i = 0; i < clumps; i += 1) {
    const x = SPRITE_SIZE / 2 + (Math.random() - 0.5) * 15;
    const y = SPRITE_SIZE / 2 + (Math.random() - 0.5) * 21;
    const radius = 9 + Math.random() * 7;
    const gradient = context.createRadialGradient(x, y, 0, x, y, radius);
    gradient.addColorStop(0, 'rgba(255,255,255,0.95)');
    gradient.addColorStop(0.55, 'rgba(253,254,255,0.8)');
    gradient.addColorStop(1, 'rgba(245,250,255,0)');

    context.fillStyle = gradient;
    context.beginPath();
    context.arc(x, y, radius, 0, Math.PI * 2);
    context.fill();
  }

  return canvas;
}

function createFlake(scene: SnowScene, fromTop: boolean): Flake {
  // 0 은 멀리 있는 작고 흐린 눈, 1 은 가까이 있는 크고 또렷한 눈
  const depth = Math.random() ** 2.1;

  return {
    depth,
    sprite: Math.floor(Math.random() * SPRITE_COUNT),
    x: Math.random() * (scene.width + 60) - 50,
    y: fromTop ? -10 - Math.random() * 24 : Math.random() * scene.height,
    width: 2.3 + depth * 4.6 + Math.random() * 0.9,
    stretch: 1.2 + Math.random() * 0.6,
    opacity: 0.5 + depth * 0.35 + Math.random() * 0.15,
    speed: 34 + depth * 62 + Math.random() * 12,
    phase: Math.random() * 6,
    phaseSpeed: 0.6 + Math.random() * 0.8,
    tilt: (Math.random() - 0.5) * 0.45,
    spin: (Math.random() - 0.5) * 0.5,
  };
}

function heightAt(drift: Drift, x: number, progress: number): number {
  const i = Math.min(drift.pile.heights.length - 1, Math.max(0, Math.round((x - drift.x) / COLUMN_WIDTH)));

  return drift.pile.heights[i] * pileRatio(progress, drift.pile.paces[i]);
}

function drawDrift(context: CanvasRenderingContext2D, drift: Drift, progress: number): void {
  const { heights, drips, paces } = drift.pile;
  const last = heights.length - 1;
  const xAt = (i: number) => drift.x + Math.min(drift.width, i * COLUMN_WIDTH);
  const ratios = paces.map((pace) => pileRatio(progress, pace));
  const top = Math.max(...heights.map((height, i) => height * ratios[i]));

  if (top < 0.35) return;

  const outline = [
    ...heights.map((height, i) => ({ x: xAt(i), y: drift.y - height * ratios[i] })),
    ...drips.map((drip, i) => ({ x: xAt(i), y: drift.y + drip * ratios[i] })).reverse(),
  ];

  context.beginPath();
  context.moveTo(xAt(0), drift.y);

  let previous = { x: xAt(0), y: drift.y };
  outline.forEach((point, i) => {
    context.quadraticCurveTo(previous.x, previous.y, (previous.x + point.x) / 2, (previous.y + point.y) / 2);

    // 오른쪽 끝은 표면 높이에서 뾰족하지 않게 만난다
    if (i === last) context.lineTo(xAt(last), drift.y);

    previous = i === last ? { x: xAt(last), y: drift.y } : point;
  });
  context.closePath();

  const gradient = context.createLinearGradient(0, drift.y - top, 0, drift.y + 4);
  gradient.addColorStop(0, '#ffffff');
  gradient.addColorStop(0.6, '#f7fafe');
  gradient.addColorStop(1, '#bed4ec');

  context.save();
  context.shadowColor = 'rgba(40,70,110,0.3)';
  context.shadowBlur = 5;
  context.shadowOffsetY = 2;
  context.fillStyle = gradient;
  context.fill();
  context.restore();
}

function drawCaps(
  context: CanvasRenderingContext2D,
  image: HTMLImageElement,
  logo: NonNullable<SnowScene['logo']>,
  progress: number,
): void {
  const scale = logo.width / LOGO_SOURCE_WIDTH;

  CAPS.forEach((cap) => {
    const ratio = Math.min(1, Math.max(0, (progress - cap.from) / (cap.to - cap.from)));
    if (ratio === 0) return;

    const height = CAP_HEIGHT * (1 - (1 - ratio) ** 2);

    context.globalAlpha = Math.min(1, ratio * 3);
    context.drawImage(
      image,
      cap.x,
      cap.row * CAP_HEIGHT,
      cap.width,
      CAP_HEIGHT,
      logo.x + cap.x * scale,
      logo.y + (CAP_BASELINE - height) * scale,
      cap.width * scale,
      height * scale,
    );
  });

  context.globalAlpha = 1;
}

export function startSnow(canvas: HTMLCanvasElement, initialScene: SnowScene, options: SnowOptions): SnowHandle {
  const context = canvas.getContext('2d');
  const driftCanvas = document.createElement('canvas');
  const driftContext = driftCanvas.getContext('2d');
  const sprites = Array.from({ length: SPRITE_COUNT }, createSprite);
  const caps = new Image();

  let scene = initialScene;
  let intensity = options.intensity;
  let progress = Math.min(1, Math.max(0, options.progress ?? 0));
  let drifts: Drift[] = [];
  let flakes: Flake[] = [];
  let scale = 1;
  let request = 0;
  let lastFrame = 0;
  let lastDriftDraw = -Infinity;
  let drawnProgress = -1;
  let skippedFrames = 0;
  let frameTimes: number[] = [];
  let stopped = false;

  caps.onload = () => {
    drawnProgress = -1;
  };
  caps.src = options.capsUrl;

  const fillSky = () => {
    const count = flakeCount(scene.width, intensity);

    flakes = flakes.slice(0, count);
    while (flakes.length < count) flakes.push(createFlake(scene, false));
  };

  const setScene = (next: SnowScene) => {
    scene = next;
    scale = Math.min(window.devicePixelRatio || 1, 2);
    drifts = scene.surfaces.map((surface) => ({
      ...surface,
      pile: createPile(surface.width, surface.depth, surface.width),
    }));

    [canvas, driftCanvas].forEach((target) => {
      target.width = Math.round(scene.width * scale);
      target.height = Math.round(scene.height * scale);
    });

    drawnProgress = -1;
    lastDriftDraw = -Infinity;
    fillSky();
  };

  const redrawDrifts = (now: number) => {
    if (!driftContext || drawnProgress === progress || now - lastDriftDraw < DRIFT_REDRAW_MS) return;

    driftContext.setTransform(scale, 0, 0, scale, 0, 0);
    driftContext.clearRect(0, 0, scene.width, scene.height);
    drifts.forEach((drift) => drawDrift(driftContext, drift, progress));

    if (scene.logo && caps.complete && caps.naturalWidth > 0) {
      drawCaps(driftContext, caps, scene.logo, progress);
    }

    drawnProgress = progress;
    lastDriftDraw = now;
  };

  const moveFlakes = (seconds: number, wind: number) => {
    flakes = flakes.map((flake) => {
      flake.phase += seconds * flake.phaseSpeed;
      flake.tilt += flake.spin * seconds * Math.cos(flake.phase);
      flake.x += (flake.speed * wind + Math.cos(flake.phase * 1.7) * (4 + flake.depth * 7)) * seconds;
      flake.y += flake.speed * (1 + 0.12 * Math.sin(flake.phase * 2.3)) * seconds;

      if (flake.x > scene.width + 14) flake.x = -12;

      const landed =
        flake.depth > 0.12 &&
        drifts.some(
          (drift) =>
            flake.x > drift.x &&
            flake.x < drift.x + drift.width &&
            flake.y > drift.y - heightAt(drift, flake.x, progress) &&
            flake.y < drift.y + 3,
        );

      return landed || flake.y > scene.height + 12 ? createFlake(scene, true) : flake;
    });
  };

  const drawFlakes = (target: CanvasRenderingContext2D, near: boolean, wind: number) => {
    flakes.forEach((flake) => {
      if (flake.depth > 0.55 !== near) return;

      const width = flake.width * 1.8;
      const height = width * flake.stretch;
      const angle = flake.tilt - wind;
      const cos = Math.cos(angle) * scale;
      const sin = Math.sin(angle) * scale;

      // 헤더 아래 끝에서 뚝 잘리지 않게 흐려진다
      target.globalAlpha = flake.opacity * Math.max(0, Math.min(1, (scene.height - flake.y) / 22));
      target.setTransform(cos, sin, -sin, cos, flake.x * scale, flake.y * scale);
      target.drawImage(sprites[flake.sprite], -width / 2, -height / 2, width, height);
    });

    target.globalAlpha = 1;
    target.setTransform(scale, 0, 0, scale, 0, 0);
  };

  const pause = () => {
    cancelAnimationFrame(request);
    request = 0;
  };

  const stop = () => {
    stopped = true;
    pause();
    caps.onload = null;
    context?.setTransform(1, 0, 0, 1, 0, 0);
    context?.clearRect(0, 0, canvas.width, canvas.height);
  };

  /** 느린 기기면 효과를 끄고 true */
  const stopIfSlow = (elapsed: number): boolean => {
    if (!options.onSlowDevice) return false;

    if (skippedFrames < WARMUP_FRAMES) {
      skippedFrames += 1;
      return false;
    }

    frameTimes.push(elapsed);
    if (frameTimes.length < MEASURED_FRAMES) return false;

    const slow = isSlowRendering(frameTimes);
    frameTimes = [];

    if (slow) {
      stop();
      options.onSlowDevice();
    }

    return slow;
  };

  const frame = (now: number) => {
    if (stopped || !context) return;

    const elapsed = lastFrame ? now - lastFrame : 0;
    lastFrame = now;

    if (elapsed > 0 && stopIfSlow(elapsed)) return;

    // 한 번 멈칫한 뒤 눈송이가 순간이동하지 않게 움직임만 짧게 끊는다
    const seconds = Math.min(0.05, elapsed / 1000);
    const wind = 0.24 + Math.sin(now * 0.00031) * 0.09 + Math.sin(now * 0.00083 + 1) * 0.05;

    progress = Math.min(1, progress + elapsed / 1000 / SNOW_FILL_SECONDS);
    moveFlakes(seconds, wind);
    redrawDrifts(now);

    context.setTransform(scale, 0, 0, scale, 0, 0);
    context.clearRect(0, 0, scene.width, scene.height);
    drawFlakes(context, false, wind);
    context.drawImage(driftCanvas, 0, 0, scene.width, scene.height);
    drawFlakes(context, true, wind);

    request = requestAnimationFrame(frame);
  };

  const resume = () => {
    if (stopped || request) return;

    lastFrame = 0;
    skippedFrames = 0;
    frameTimes = [];
    request = requestAnimationFrame(frame);
  };

  setScene(initialScene);
  resume();

  return {
    setScene,
    setIntensity: (next) => {
      intensity = next;
      fillSky();
    },
    pause,
    resume,
    stop,
    progress: () => progress,
  };
}
