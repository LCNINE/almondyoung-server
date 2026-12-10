'use client';

import { cn } from '@/lib/utils/ui';

export const STOREFRONT_URL = (
  process.env.NEXT_PUBLIC_STOREFRONT_URL ?? ''
).replace(/\/+$/, '');

/** 판매처를 누르면 여는 판매처 사이트 */
export const CHANNEL_SITE: Record<string, string> = {
  medusa: STOREFRONT_URL,
  naver: 'https://sell.smartstore.naver.com/#/home/about',
  coupang: 'https://wing.coupang.com',
};

export const CHANNEL_NAME: Record<string, string> = {
  medusa: '자사몰',
  naver: '아몬드영',
  coupang: '쿠팡',
  '3pl': '수기·기타',
};

export function ChannelCell({
  channel,
  vendorName,
}: {
  channel: string;
  vendorName?: string;
}) {
  const site = CHANNEL_SITE[channel];
  const content = (
    <>
      <span
        className={cn(
          'inline-block rounded border border-[#ccc] bg-white px-1.5 py-1 text-[11px] leading-[1.15] font-bold text-[#333]',
          channel === 'naver' && 'border-[#03a94d] bg-[#03a94d] text-white',
          channel === 'coupang' && 'border-[#e0b20c] bg-[#f5c518] text-[#222]'
        )}
      >
        {channel === 'naver' ? (
          'N 스토어'
        ) : channel === 'coupang' ? (
          '쿠팡'
        ) : channel === '3pl' ? (
          '수기'
        ) : (
          <>
            ALMOND
            <br />
            YOUNG
          </>
        )}
      </span>
      <span className="mt-0.5 block text-[#1d4f91]">
        {vendorName ?? CHANNEL_NAME[channel] ?? channel}
      </span>
    </>
  );

  return site ? (
    <a href={site} target="_blank" rel="noreferrer">
      {content}
    </a>
  ) : (
    content
  );
}
