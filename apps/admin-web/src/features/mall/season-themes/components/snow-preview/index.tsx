'use client';

import {
  startSnow,
  type SnowHandle,
  type SnowIntensity,
  type SnowScene,
} from '@packages/season-snow';
import snowCaps from '@packages/season-snow/snow-caps.webp';
import type { StaticImageData } from 'next/image';
import Image from 'next/image';
import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils/ui';
import mobileHeader from '../../assets/header-mobile.webp';
import pcHeader from '../../assets/header-pc.webp';

export type PreviewDevice = 'pc' | 'mobile';

/** 헤더 그림 안에서 로고와 눈 쌓일 자리의 위치. 그림을 바꾸면 함께 고친다. */
const PREVIEWS: Record<
  PreviewDevice,
  { image: StaticImageData; scene: SnowScene; className: string }
> = {
  pc: {
    image: pcHeader,
    className: 'w-full',
    scene: {
      width: 1440,
      height: 191,
      logo: { x: 248, y: 92, width: 184 },
      surfaces: [
        { x: 112, y: 79, width: 116, depth: 17 },
        { x: 452, y: 93, width: 759, depth: 15 },
        { x: 1232, y: 147, width: 87, depth: 11 },
      ],
    },
  },
  mobile: {
    image: mobileHeader,
    className: 'w-full max-w-[390px]',
    scene: {
      width: 390,
      height: 177,
      logo: { x: 12, y: 80.5, width: 160 },
      surfaces: [{ x: 12, y: 125, width: 366, depth: 12 }],
    },
  },
};

type Props = { device: PreviewDevice; intensity: SnowIntensity };

export function SnowPreview({ device, intensity }: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const snowRef = useRef<SnowHandle | null>(null);
  const progressRef = useRef(0);
  const intensityRef = useRef(intensity);
  const { image, scene, className } = PREVIEWS[device];

  useEffect(() => {
    if (!canvasRef.current) return;

    const snow = startSnow(canvasRef.current, scene, {
      intensity: intensityRef.current,
      capsUrl: snowCaps.src,
      progress: progressRef.current,
    });
    snowRef.current = snow;

    return () => {
      progressRef.current = snow.progress();
      snow.stop();
    };
  }, [scene]);

  useEffect(() => {
    intensityRef.current = intensity;
    snowRef.current?.setIntensity(intensity);
  }, [intensity]);

  return (
    <div
      className={cn('relative overflow-hidden rounded-md shadow-md', className)}
    >
      <Image src={image} alt="" unoptimized className="block h-auto w-full" />
      <canvas
        ref={canvasRef}
        role="img"
        aria-label={`${device === 'pc' ? 'PC' : '모바일'} 헤더에 눈이 내리는 미리보기`}
        className="absolute inset-0 h-full w-full"
      />
    </div>
  );
}
