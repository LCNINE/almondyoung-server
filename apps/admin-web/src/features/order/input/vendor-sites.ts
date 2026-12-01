import type { ManualOrderVendorSite } from '@/lib/api/domains/orders/order-inputs.client';

export type VendorSite = {
  value: ManualOrderVendorSite;
  label: string;
  url: string;
};

/** 판매처 사이트. 고른 사이트의 배지와 바로가기 주소를 쓴다 */
export const VENDOR_SITE_GROUPS: { title: string; sites: VendorSite[] }[] = [
  {
    title: '오픈마켓',
    sites: [
      {
        value: 'smartstore',
        label: '스마트스토어',
        url: 'https://sell.smartstore.naver.com/#/home/about',
      },
      { value: 'coupang', label: '쿠팡', url: 'https://wing.coupang.com' },
      {
        value: 'esm',
        label: 'ESM (지마켓·옥션)',
        url: 'https://www.esmplus.com',
      },
      { value: '11st', label: '11번가', url: 'https://soffice.11st.co.kr' },
      {
        value: 'kakao',
        label: '카카오톡스토어',
        url: 'https://store-sell.kakao.com',
      },
      { value: 'domeggook', label: '도매꾹', url: 'https://domeggook.com' },
    ],
  },
  {
    title: '개인몰',
    sites: [
      {
        value: 'cafe24',
        label: '카페24',
        url: 'https://eclogin.cafe24.com/Shop/',
      },
      { value: 'godo', label: '고도몰', url: 'https://www.godo.co.kr' },
    ],
  },
  {
    title: '직접 입력',
    sites: [
      { value: 'phone', label: '전화주문접수', url: '' },
      { value: 'etc', label: '기타', url: '' },
    ],
  },
];

export const VENDOR_SITES = VENDOR_SITE_GROUPS.flatMap(({ sites }) => sites);

export const siteOf = (value: ManualOrderVendorSite): VendorSite =>
  VENDOR_SITES.find((site) => site.value === value) ?? {
    value: 'etc',
    label: '기타',
    url: '',
  };

/** 누르면 여는 주소. 따로 적은 주소가 먼저다 */
export function vendorUrl(vendor: {
  site: ManualOrderVendorSite;
  siteUrl: string;
}): string {
  const url = vendor.siteUrl || siteOf(vendor.site).url;

  return /^https?:\/\//i.test(url) ? url : '';
}
