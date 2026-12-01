import type { ReactNode } from 'react';
import type {
  ManualOrderVendor,
  ManualOrderVendorSite,
} from '@/lib/api/domains/orders/order-inputs.client';
import { siteOf, vendorUrl } from './vendor-sites';

const BOX = { x: 0.5, y: 0.5, width: 59, height: 22, rx: 1.5 };
const FONT = 'Pretendard, "Apple SD Gothic Neo", "Malgun Gothic", sans-serif';

const COUPANG: [string, string][] = [
  ['coup', '#6b2c14'],
  ['a', '#d9301f'],
  ['n', '#f2a100'],
  ['g', '#1793d1'],
];

/** 연동하지 않는 사이트의 글자 배지 */
const word = (text: string, fill: string, fontSize: number) => (
  <text
    x="30"
    y="15.5"
    fontSize={fontSize}
    fontWeight="800"
    letterSpacing="-0.3"
    textAnchor="middle"
    fill={fill}
  >
    {text}
  </text>
);

const MARKS: Record<string, ReactNode> = {
  medusa: (
    <image
      href="/vendors/almondyoung.png"
      x="2"
      y="5.5"
      width="56"
      height="12"
    />
  ),
  naver: (
    <>
      <rect x="4" y="3" width="10" height="10" rx="1" fill="#03c75a" />
      <path
        d="M6.4 5.2v1.2a2.6 2.6 0 0 0 5.2 0V5.2"
        fill="none"
        stroke="#fff"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <text x="16.5" y="11" fontSize="7.8" fontWeight="600" fill="#444">
        스마트스토어
      </text>
      <text
        x="55.5"
        y="20"
        fontSize="7.5"
        fontWeight="800"
        fill="#128a3e"
        textAnchor="end"
      >
        API
      </text>
    </>
  ),
  coupang: (
    <>
      <text
        x="30"
        y="10.5"
        fontSize="11.5"
        fontWeight="800"
        letterSpacing="-0.3"
        textAnchor="middle"
      >
        {COUPANG.map(([text, fill]) => (
          <tspan key={text} fill={fill}>
            {text}
          </tspan>
        ))}
      </text>
      <text
        x="30"
        y="20.5"
        fontSize="8.5"
        fontWeight="600"
        fill="#2d7a2d"
        textAnchor="middle"
      >
        API
      </text>
    </>
  ),
  smartstore: (
    <>
      <rect x="4" y="6.5" width="10" height="10" rx="1" fill="#03c75a" />
      <path
        d="M6.4 8.7v1.2a2.6 2.6 0 0 0 5.2 0V8.7"
        fill="none"
        stroke="#fff"
        strokeWidth="1.5"
        strokeLinecap="round"
      />
      <text x="16.5" y="14.5" fontSize="7.8" fontWeight="600" fill="#444">
        스마트스토어
      </text>
    </>
  ),
  coupangSite: (
    <text
      x="30"
      y="15.5"
      fontSize="12"
      fontWeight="800"
      letterSpacing="-0.3"
      textAnchor="middle"
    >
      {COUPANG.map(([text, fill]) => (
        <tspan key={text} fill={fill}>
          {text}
        </tspan>
      ))}
    </text>
  ),
  esm: word('ESM PLUS', '#2c5aa0', 10.5),
  '11st': word('11번가', '#d8232a', 12.5),
  kakao: (
    <>
      <rect x="1" y="1" width="58" height="21" rx="1.2" fill="#fee500" />
      {word('톡스토어', '#3c1e1e', 11.5)}
    </>
  ),
  domeggook: word('도매꾹', '#1f5fb0', 13),
  cafe24: (
    <text
      x="30"
      y="15.5"
      fontSize="13"
      fontWeight="800"
      letterSpacing="-0.4"
      textAnchor="middle"
      fill="#222"
    >
      cafe<tspan fill="#1a73d9">24</tspan>
    </text>
  ),
  godo: word('godo:', '#c2202f', 13.5),
  etc: word('기타', '#555', 13),
  excel: (
    <>
      <rect x="8" y="5" width="13" height="13" rx="1.5" fill="#1d7044" />
      <path
        d="m11.7 8.5 5.6 6m0-6-5.6 6"
        stroke="#fff"
        strokeWidth="1.7"
        strokeLinecap="round"
      />
      <text x="26" y="16" fontSize="12" fontWeight="700" fill="#1d7044">
        엑셀
      </text>
    </>
  ),
  direct: (
    <>
      <path
        d="M8 9.2C8 6.6 11 5.2 15 5.2s7 1.4 7 4v1.5h-3.9V9c-2-.7-4.2-.7-6.2 0v1.7H8V9.2Zm4.2 2.2h5.6l3 4.9c.4.8 0 1.7-.9 1.7h-9.8c-.9 0-1.3-.9-.9-1.7l3-4.9Z"
        fill="#e0b000"
      />
      <circle cx="15" cy="14.4" r="1.7" fill="#fff" />
      <text x="26" y="16" fontSize="12" fontWeight="700" fill="#5d8a1f">
        전화
      </text>
    </>
  ),
};

/** 등록 판매처가 고른 사이트의 배지 */
export const siteMark = (site: ManualOrderVendorSite): string =>
  site === 'coupang' ? 'coupangSite' : site === 'phone' ? 'direct' : site;

/** 판매처 바로가기 배지 */
export function VendorMark({ kind, label }: { kind: string; label: string }) {
  return (
    <svg
      role="img"
      aria-label={label}
      viewBox="0 0 60 23"
      className="mx-auto h-[23px]! w-[60px]!"
      fontFamily={FONT}
    >
      <rect {...BOX} fill="#fff" stroke="#ccc" />
      {MARKS[kind]}
    </svg>
  );
}

/** 등록 판매처의 배지. 주소가 있으면 누르면 열린다 */
export function VendorShortcut({
  vendor,
}: {
  vendor: Pick<ManualOrderVendor, 'site' | 'siteUrl'>;
}) {
  const url = vendorUrl(vendor);
  const mark = (
    <VendorMark
      kind={siteMark(vendor.site)}
      label={siteOf(vendor.site).label}
    />
  );

  return url ? (
    <a href={url} target="_blank" rel="noreferrer">
      {mark}
    </a>
  ) : (
    mark
  );
}
