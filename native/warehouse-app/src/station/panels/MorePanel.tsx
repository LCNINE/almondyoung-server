import { Link, type LinkProps } from '@tanstack/react-router';

const MORE: readonly { title: string; sub: string; to: LinkProps['to'] }[] = [
  { title: '실사', sub: '선반의 실제 수량을 세요', to: '/stocktaking' },
  {
    title: '선반 복귀',
    sub: '내 바구니의 상품을 원래 선반에 돌려놓아요',
    to: '/returns/putaway',
  },
  {
    title: '제조 완료 등록',
    sub: '만든 상품을 재고에 넣어요',
    to: '/inventory/manufacture',
  },
  { title: '라벨 출력', sub: '선반 라벨', to: '/putaway/location-labels' },
  { title: '배치 현황', sub: '오늘 배치와 상자 진행', to: '/outbound/batches' },
  { title: '입고 내역', sub: '받은 것과 취소', to: '/inbound/history' },
  { title: '로케이션', sub: '선반 목록', to: '/locations' },
  { title: '재고 이동', sub: '선반 사이로 옮겨요', to: '/movement' },
];

export function MorePanel({ onGo }: { onGo(): void }) {
  return (
    <ul className="m-0 list-none p-0">
      {MORE.map((item) => (
        <li key={item.to}>
          <Link
            to={item.to}
            onClick={onGo}
            className="flex min-h-12 flex-col justify-center rounded-[10px] px-3 py-1.5 text-base text-[#1d1d1f] hover:bg-[#f2f2f4]"
          >
            {item.title}
            <span className="mt-0.5 text-[13px] text-[#6e6e73]">
              {item.sub}
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
